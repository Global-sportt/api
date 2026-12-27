import {
  lockChargeRow,
  lockPayablePeriod,
  type LockedSubscription,
} from './payment-reservation';
import {
  SubscriptionChargeStatus,
  SubscriptionStatus,
  type Prisma,
} from '@prisma/client';
import type { AppLogger } from '@/common/logging/app-logger.service';
import { persistReservedSession } from './checkout-persistence';
import { DEFAULT_RETRIES, GRACE_DAYS, renewalGraceEndsAt } from './billing-cycle';
import type { AppConfigService } from '@/config/app-config.service';
import type { PaymentGateway } from '@/modules/card-payments/gateway/payment-gateway.types';
import type { PrismaService } from '@/prisma/prisma.service';
import {
  hasAutoChargeConsent,
  isUniqueViolation,
  logSubscriptionEvent,
  openCheckout,
} from './subscriptions.support';
import { subscriptionSettings } from './subscription-settings';

/**
 * Apertura del cobro automático diario: reserva del intento antes de la
 * llamada al gateway, revalidación de las condiciones y cierre del intento.
 * La fila del cobro serializa el intento (`(period, attempt)` es único): solo
 * la ejecución que gana el INSERT abre sesión en el gateway.
 */

/** Período de mentira de un `dryRun`: no existe fila y no se escribe ninguna. */
export const DRY_RUN_PERIOD_ID = 'dry-run-period';

/** Frecuencia mínima entre reintentos y lease de la reserva, desde `.env`. */
export const RETRY_INTERVAL_MS = subscriptionSettings().retryIntervalMs;
export const DAILY_CHARGE_ATTEMPT = 1;
export const DAILY_RESERVATION_LEASE_MS = subscriptionSettings().reservationLeaseMs;

/**
 * Reloj del intento: se lee al adquirir la reserva y otra vez al completarla.
 *
 * La hora del lote llega congelada desde el arranque de la pasada y puede ser
 * anterior al margen de reclamo. Fechar con ella deja la reserva «muerta» antes
 * de nacer —una pasada que arranca 16 minutos después la reclama mientras la
 * sesión todavía está en vuelo y abre un segundo checkout para el mismo
 * período—, así que el lease y la versión se leen del reloj real, inyectado en
 * los tests.
 */
export type ChargeClock = () => Date;

/** Reloj real: el que fecha la reserva cuando nadie inyecta uno. */
export const systemClock: ChargeClock = () => new Date();

/**
 * Referencia estable del intento: período e intento, sin azar.
 *
 * El reintento del mismo intento reusa la referencia, de modo que la sesión que
 * abrió una pasada interrumpida sigue apuntando al mismo cobro y un webhook
 * tardío encuentra su fila. Se quitan los guiones para no alargar la
 * referencia que viaja al gateway.
 */
export function dailyChargeReference(
  periodId: string,
  attempt: number = DAILY_CHARGE_ATTEMPT,
): string {
  return `sub_${periodId.replaceAll('-', '')}a${attempt}`;
}

/**
 * Cobro automático posible según lo leído en el lote: renovación encendida,
 * consentimiento vigente e importe mayor que cero. El importe sale del período
 * persistido, nunca de un precio recalculado.
 */
export function acceptsAutomaticCharge(
  subscription: {
    autoRenew: boolean;
    autoChargeConsentAt: Date | null;
    autoChargeRevokedAt: Date | null;
  },
  amountMinor: bigint,
): boolean {
  // Misma forma negada que el guard original: con un importe real equivale a
  // `> 0n`, y no cambia el comportamiento ante una fila parcial.
  return (
    subscription.autoRenew &&
    hasAutoChargeConsent(subscription) &&
    !(amountMinor <= 0n)
  );
}

/** Fila del intento tal como la lee la reserva. */
export interface DailyChargeRow {
  id: string;
  reference: string;
  attempt: number;
  status: SubscriptionChargeStatus;
  providerStatus?: string | null;
  providerTransactionId?: string | null;
  checkoutSessionId: string | null;
  updatedAt: Date;
}

const RESERVATION_SELECT = {
  id: true,
  reference: true,
  attempt: true,
  status: true,
  providerStatus: true,
  providerTransactionId: true,
  checkoutSessionId: true,
  updatedAt: true,
} satisfies Prisma.SubscriptionChargeSelect;

/**
 * Una reserva es reclamable cuando nadie llegó a guardar su sesión y ya pasó el
 * margen: es el intento de una pasada que murió entre la reserva y el gateway.
 * Una fila con sesión, liquidada o recién tocada no se toca.
 */
export function isReclaimableReservation(
  row: DailyChargeRow,
  now: Date,
): boolean {
  if (row.providerTransactionId || row.checkoutSessionId !== null) return false;
  if (
    row.status !== SubscriptionChargeStatus.pending &&
    row.status !== SubscriptionChargeStatus.failed
  ) {
    return false;
  }
  return now.getTime() - row.updatedAt.getTime() >= DAILY_RESERVATION_LEASE_MS;
}

/** Resultado de mirar el período antes de reservar. */
export interface DailyReservation {
  nextAttempt?: number;
  /** Ya hay un intento vivo (o en vuelo) del período: no se cobra otra vez. */
  blocked: boolean;
  /** Reserva reclamable del período, si la hay. */
  row: DailyChargeRow | null;
}

/**
 * Estado del intento del período. Un `dryRun` sobre un período que aún no
 * existe no consulta nada: su identificador es un marcador, no un UUID.
 *
 * `leaseNow` es el reloj real del intento, no la hora congelada del lote: el
 * margen de reclamo se mide contra el `updatedAt` que escribió el reloj real, y
 * comparar dos relojes distintos —el del lote puede ir por detrás o por delante
 * del reloj vivo— entrega una reserva recién creada a la pasada solapada. La
 * hora del lote solo selecciona qué suscripciones están vencidas.
 *
 * La lectura pide el intento de mayor número, no una fila cualquiera: el
 * portal también abre intentos. Una sesión pendiente impide otro intento.
 */
export async function loadDailyReservation(
  prisma: PrismaService,
  periodId: string,
  leaseNow: Date,
): Promise<DailyReservation> {
  if (periodId === DRY_RUN_PERIOD_ID) return { blocked: false, row: null };

  const row = await prisma.subscriptionCharge.findFirst({
    where: { periodId },
    orderBy: { attempt: 'desc' },
    select: RESERVATION_SELECT,
  });
  if (row === null) return { blocked: false, row: null };

  if (row.providerStatus === 'checkout_blocked' && !row.checkoutSessionId) {
    return { blocked:true, row };
  }
  const rejected = row.status === SubscriptionChargeStatus.declined ||
    row.status === SubscriptionChargeStatus.failed;
  const elapsed = leaseNow.getTime() - row.updatedAt.getTime();
  // Una sesión viva o un resultado incierto nunca se sustituyen por otro cargo.
  // El plazo se cuenta desde el último fallo, también si hay varias réplicas.
  if (rejected && (row.checkoutSessionId || row.providerTransactionId) && elapsed >= RETRY_INTERVAL_MS) {
    return { blocked: false, row: null, nextAttempt: row.attempt + 1 };
  }
  const automatic = row.reference === dailyChargeReference(periodId, row.attempt);
  return {
    blocked: !automatic || elapsed < RETRY_INTERVAL_MS || !isReclaimableReservation(row, leaseNow),
    row,
  };
}

/** Condiciones que la reserva tenía que cumplir y que se releen ahora. */
export interface DailyChargeSnapshot {
  status: SubscriptionStatus;
  autoRenew: boolean;
  /** Baja programada: el ciclo no se renueva, así que no hay nada que cobrar. */
  cancelAtPeriodEnd: boolean;
  autoChargeConsentAt: Date | null;
  autoChargeRevokedAt: Date | null;
  currentPeriodEnd: Date | null;
}

const FRESH_SELECT = {
  status: true,
  autoRenew: true,
  cancelAtPeriodEnd: true,
  autoChargeConsentAt: true,
  autoChargeRevokedAt: true,
  currentPeriodEnd: true,
} satisfies Prisma.SubscriptionSelect;

/**
 * Revalidación justo antes de abrir el checkout: entre la lectura del lote y la
 * llamada al gateway el socio pudo revocar el consentimiento, apagar la
 * renovación, programar la baja o cerrar el ciclo. Abrir una sesión contra un
 * contrato que ya cambió es cobrarle a quien ya no lo autorizó.
 *
 * La baja programada se relee aquí y no solo en el lote: la pasada puede tardar
 * minutos entre la selección y el gateway, y una sede que pidió no renovar no
 * debe recibir un checkout del ciclo que acaba de rechazar.
 */
export function dailyChargeStillAllowed(
  fresh: DailyChargeSnapshot | null,
  periodStart: Date,
  now: Date,
): boolean {
  if (fresh === null) return false;
  if (fresh.status !== SubscriptionStatus.active) return false;
  if (fresh.cancelAtPeriodEnd) return false;
  if (!fresh.autoRenew) return false;
  if (consentRevoked(fresh)) return false;
  if (now >= renewalGraceEndsAt(periodStart)) return false;
  return fresh.currentPeriodEnd?.getTime() === periodStart.getTime();
}

/**
 * Solo una revocación explícita del consentimiento detiene la apertura: el
 * intento reservado nació de un consentimiento vigente, y volver a concederlo
 * deja `revokedAt` anterior a `consentAt`.
 */
function consentRevoked(fresh: DailyChargeSnapshot): boolean {
  if (fresh.autoChargeRevokedAt === null) return false;
  if (fresh.autoChargeConsentAt === null) return true;
  return fresh.autoChargeRevokedAt.getTime() >= fresh.autoChargeConsentAt.getTime();
}

/** Lo que el cobro toma del período persistido: nunca un precio recalculado. */
export interface ChargeablePeriod {
  id: string;
  amountMinor: bigint;
  currency: string;
}

export interface DailyChargeDeps {
  prisma: PrismaService;
  config: AppConfigService;
  logger: AppLogger;
  gateway: PaymentGateway;
  /** Reloj real (inyectable) del lease y de la versión del intento. */
  clock: ChargeClock;
}

export interface DailyChargeInput {
  nextAttempt?: number;
  subscriptionId: string;
  period: ChargeablePeriod;
  periodStart: Date;
  /** Reserva reclamable del período; `null` cuando el intento hay que crearlo. */
  reservation: DailyChargeRow | null;
}

/** Cómo cuenta la pasada este período. */
export type DailyChargeOutcome = 'charged' | 'skipped' | 'withoutSession';

/**
 * Un período: reservar el intento, revalidar y abrir la sesión.
 *
 * La reserva se escribe antes de hablar con el gateway. Si otra ejecución la
 * ganó, esta no llama al gateway y la sesión queda una sola. Cualquier fallo
 * posterior deja el intento marcado y reclamable: no hay sesión guardada sin
 * cobro ni cobro bloqueado para siempre.
 */
export async function openDailyChargeAttempt(
  deps: DailyChargeDeps,
  input: DailyChargeInput,
): Promise<DailyChargeOutcome> {
  // Lease y versión se leen del reloj real en el instante de adquirir el
  // intento: la hora del lote puede ser anterior al margen de reclamo y
  // fechar la reserva con ella la entrega muerta a la pasada siguiente.
  const acquiredAt = deps.clock();
  let claimed: ClaimedCharge | null;
  try {
    claimed = await deps.prisma.$transaction(async tx => {
      // Cargo → suscripción → período: el orden común del módulo. El intento
      // que se retoma se bloquea antes de mirar el período, y la reserva nueva
      // nace dentro de la transacción, así que nadie más puede tenerla tomada.
      const lost = input.reservation !== null &&
        !await lockChargeRow(tx, input.reservation.id);
      if (lost || !await lockPayablePeriod(tx, input.subscriptionId, input.period.id)) return null;
      return input.reservation === null
        ? reserveAttempt(tx, input, acquiredAt)
        : reclaimAttempt(tx, input.reservation, acquiredAt, input.period.id);
    });
  } catch (error) {
    if (isUniqueViolation(error)) return 'skipped';
    throw error;
  }
  if (claimed === null) return 'skipped';

  const fresh = await deps.prisma.subscription.findUnique({
    where: { id: input.subscriptionId },
    select: FRESH_SELECT,
  });
  if (!dailyChargeStillAllowed(fresh, input.periodStart, deps.clock())) {
    const marked = await markAttemptFailed(
      deps,
      claimed,
      input,
      'revalidation_failed',
    );
    return marked ? 'withoutSession' : 'skipped';
  }

  try {
    const session = await openCheckout(
      deps.gateway,
      deps.config,
      claimed.reference,
      input.period.amountMinor,
      input.period.currency,
      `Período ${input.periodStart.toISOString().slice(0, 10)}`,
    );
    // La respuesta del gateway llega tarde: el cargo pudo quedar pagado por el
    // webhook, reclamado por otra pasada o haber perdido la autorización de
    // cobro mientras el checkout estaba en vuelo.
    const outcome = await recordSession(deps, claimed, session.sessionId, input);
    if (outcome === 'withdrawn') {
      return discardOrphanSession(deps, claimed, input, session.sessionId);
    }
    if (outcome === 'superseded') {
      deps.logger.raw.warn(
        {
          event: 'subscription_daily_session_superseded',
          subscriptionId: input.subscriptionId,
          reference: claimed.reference,
        },
        'subscription_daily_session_superseded',
      );
      return 'skipped';
    }
    return 'charged';
  } catch (error) {
    if (isUniqueViolation(error)) return 'skipped';
    deps.logger.raw.warn(
      {
        event: 'subscription_daily_charge_failed',
        subscriptionId: input.subscriptionId,
        reason: reasonOf(error),
      },
      'subscription_daily_charge_failed',
    );
    const reason = checkoutFailureKind(error);
    const marked = await markAttemptFailed(deps, claimed, input, reason);
    return marked ? 'withoutSession' : 'skipped';
  }
}

/** Intento reclamado: la fila y la versión que esta pasada tiene derecho a completar. */
interface ClaimedCharge {
  id: string;
  reference: string;
  /** `updatedAt` con el que esta pasada reservó o reclamó la fila. */
  version: Date;
}

/**
 * Reserva del intento. `(period, attempt)` es único: la ejecución que pierde
 * el INSERT no abre sesión, así que esta pasada no llama al gateway.
 */
async function reserveAttempt(
  prisma: Prisma.TransactionClient,
  input: DailyChargeInput,
  acquiredAt: Date,
): Promise<ClaimedCharge | null> {
  try {
    const created = await prisma.subscriptionCharge.create({
      data: {
        subscriptionId: input.subscriptionId,
        periodId: input.period.id,
        attempt: input.nextAttempt ?? DAILY_CHARGE_ATTEMPT,
        reference: dailyChargeReference(input.period.id, input.nextAttempt),
        amountMinor: input.period.amountMinor,
        currency: input.period.currency,
        // La reserva nace con el reloj real de este intento, no con el del
        // servidor de base ni con la hora congelada del lote: el margen de
        // reclamo se calcula contra una hora viva, y un desfase convertiría
        // una reserva recién creada en «muerta», abriendo una segunda sesión
        // para el mismo período.
        updatedAt: acquiredAt,
      },
      select: { id: true, reference: true },
    });
    return { id: created.id, reference: created.reference, version: acquiredAt };
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    return null;
  }
}

/**
 * Reclamo de una reserva muerta. El `UPDATE` condicionado a la versión leída
 * es la carrera: dos ejecuciones que ven la misma reserva vieja compiten por
 * el mismo `updatedAt` y solo una obtiene `count = 1`. El éxito devuelve la
 * fila a `pending` antes de hablar con el gateway, para que un webhook o una
 * pasada concurrente nunca la vean como «fallida» mientras hay un checkout en
 * vuelo.
 *
 * El diario solo reclama sus referencias deterministas.
 */
async function reclaimAttempt(
  prisma: Prisma.TransactionClient,
  row: DailyChargeRow,
  acquiredAt: Date,
  periodId: string,
): Promise<ClaimedCharge | null> {
  if (row.reference !== dailyChargeReference(periodId, row.attempt)) return null;

  const { count } = await prisma.subscriptionCharge.updateMany({
    where: {
      id: row.id,
      attempt: row.attempt,
      providerTransactionId: null,
      checkoutSessionId: null,
      status: {
        in: [SubscriptionChargeStatus.pending, SubscriptionChargeStatus.failed],
      },
      updatedAt: row.updatedAt,
    },
    data: { status: SubscriptionChargeStatus.pending, updatedAt: acquiredAt },
  });
  if (count === 0) return null;
  return { id: row.id, reference: row.reference, version: acquiredAt };
}

/** Cómo terminó el registro de la sesión que el gateway ya abrió. */
type SessionOutcome = 'recorded' | 'superseded' | 'withdrawn';

/**
 * La sesión y su evento `daily_charge_opened`, en la misma transacción y solo
 * si la fila sigue siendo la versión que esta pasada reservó: sin sesión
 * guardada, con el estado que dejó el reclamo y sin haber cambiado desde
 * entonces. Si el webhook ya la finalizó o otra pasada la reclamó, el
 * `UPDATE` no encuentra fila y no se escribe nada.
 *
 * Bloquea cargo → suscripción → período, el orden común del módulo: es el mismo
 * con el que la confirmación del webhook y la aprobación de una transferencia
 * escriben sobre el período. La baja programada, la renovación y el
 * consentimiento se releen bajo ese bloqueo porque la pasada los comprobó antes
 * de llamar al gateway, y la sede pudo pedir la baja mientras la sesión estaba
 * en vuelo: el contrato que ya no admite el cobro no recibe checkout.
 */
async function recordSession(
  deps: DailyChargeDeps,
  claimed: ClaimedCharge,
  sessionId: string,
  input: DailyChargeInput,
): Promise<SessionOutcome> {
  // El cierre vuelve a leer el reloj: entre la reserva y la respuesta del
  // gateway pueden pasar minutos, y el `updatedAt` que queda escrito es el que
  // mide el margen de reclamo de la pasada siguiente.
  const completedAt = deps.clock();
  return persistReservedSession(() => deps.prisma.$transaction(
    async (tx): Promise<SessionOutcome> => {
      if (!await lockChargeRow(tx, claimed.id)) return 'superseded';
      // El período pudo pagarse mientras el checkout estaba en vuelo (una
      // transferencia aprobada): se bloquea y revalida antes del CAS para no
      // publicar la sesión del diario contra una obligación ya cerrada. El
      // estado que devuelve es el del contrato bajo el mismo bloqueo.
      const locked = await lockPayablePeriod(tx, input.subscriptionId, input.period.id);
      if (locked === null) return 'superseded';
      if (!dailyChargeStillAllowed(lockedContract(locked), input.periodStart, completedAt)) {
        return 'withdrawn';
      }
      const written = await tx.subscriptionCharge.updateMany({
        where: {
          id: claimed.id,
          checkoutSessionId: null,
          status: SubscriptionChargeStatus.pending,
          updatedAt: claimed.version,
        },
        data: {
          // Una reserva reclamada vuelve a estar viva: hay sesión para pagar.
          status: SubscriptionChargeStatus.pending,
          checkoutSessionId: sessionId,
          updatedAt: completedAt,
        },
      });
      if (written.count === 0) return 'superseded';

      await logSubscriptionEvent(
        tx,
        input.subscriptionId,
        'daily_charge_opened',
        null,
        {
          graceDays: GRACE_DAYS, retryHours: RETRY_INTERVAL_MS / 3600000,
          maxRetries: deps.config.env.SUBSCRIPTIONS_MAX_RETRIES ?? DEFAULT_RETRIES,
          periodId: input.period.id,
          reference: claimed.reference,
          now: completedAt.toISOString(),
        },
      );
      return 'recorded';
    },
  ));
}

/** El contrato bloqueado, con la forma que decide la revalidación del diario. */
function lockedContract(locked: LockedSubscription): DailyChargeSnapshot {
  return {
    status: locked.subscription_status,
    autoRenew: locked.auto_renew,
    cancelAtPeriodEnd: locked.cancel_at_period_end,
    autoChargeConsentAt: locked.auto_charge_consent_at,
    autoChargeRevokedAt: locked.auto_charge_revoked_at,
    currentPeriodEnd: locked.current_period_end,
  };
}

/**
 * La baja programada llegó mientras el checkout estaba en vuelo: la sesión no
 * se publica —publicarla dejaría a la sede pagando un ciclo que acaba de
 * rechazar— pero tampoco se revoca, porque el gateway no ofrece cancelar una
 * sesión sin cobro. Se registra con su referencia para conciliarla y el intento
 * se cierra, así la pasada siguiente no lo reclama. Si el pago de esa sesión
 * llegara igual, el webhook lo resuelve por la referencia como cualquier otro
 * ingreso: se aplica o va a conciliación, no se pierde.
 */
async function discardOrphanSession(
  deps: DailyChargeDeps,
  claimed: ClaimedCharge,
  input: DailyChargeInput,
  sessionId: string,
): Promise<DailyChargeOutcome> {
  deps.logger.raw.warn(
    {
      event: 'subscription_daily_session_orphaned',
      subscriptionId: input.subscriptionId,
      reference: claimed.reference,
      sessionId,
    },
    'subscription_daily_session_orphaned',
  );
  const marked = await markAttemptFailed(deps, claimed, input, 'contract_withdrawn');
  return marked ? 'withoutSession' : 'skipped';
}

/**
 * Fallo recuperable: el intento queda marcado (el evento dice por qué) y sin
 * sesión guardada, así que la siguiente pasada lo reclama con la misma
 * referencia en lugar de dejarlo bloqueado o de abrir una sesión sin cobro.
 *
 * Como el registro de la sesión, el cierre es un CAS sobre la versión
 * reservada: si el webhook ya cobró el intento o una pasada posterior lo
 * reclamó, no se marca `failed` ni se escribe el evento. Devuelve `false`
 * cuando esta pasada perdió el intento.
 */
async function markAttemptFailed(
  deps: DailyChargeDeps,
  claimed: ClaimedCharge,
  input: DailyChargeInput,
  reason: string,
): Promise<boolean> {
  try {
    // La versión del cierre también es la del reloj real: la fila queda
    // reclamable cuando de verdad pasa el margen, no antes.
    const completedAt = deps.clock();
    return await deps.prisma.$transaction(async (tx) => {
      const written = await tx.subscriptionCharge.updateMany({
        where: {
          id: claimed.id,
          checkoutSessionId: null,
          status: SubscriptionChargeStatus.pending,
          updatedAt: claimed.version,
        },
        // El intento fallido fecha su `updatedAt` con el reloj real, igual que
        // la reserva: el margen de reclamo se mide contra una hora viva.
        data: {
          status: SubscriptionChargeStatus.failed, updatedAt: completedAt,
          ...(reason==='checkout_blocked' ? {providerStatus:reason} : {}),
        },
      });
      if (written.count === 0) return false;

      await logSubscriptionEvent(
        tx,
        input.subscriptionId,
        'daily_charge_failed',
        null,
        {
          graceDays: GRACE_DAYS, retryHours: RETRY_INTERVAL_MS / 3600000,
          maxRetries: deps.config.env.SUBSCRIPTIONS_MAX_RETRIES ?? DEFAULT_RETRIES,
          periodId: input.period.id,
          reference: claimed.reference,
          reason,
          now: completedAt.toISOString(),
        },
      );
      return true;
    });
  } catch (error) {
    deps.logger.raw.warn(
      {
        event: 'subscription_daily_release_failed',
        subscriptionId: input.subscriptionId,
        reason: reasonOf(error),
      },
      'subscription_daily_release_failed',
    );
    return false;
  }
}

/** Un error de configuración requiere intervención antes de repetirlo. */
export function checkoutFailureKind(error: unknown) {
  if (!error || typeof error !== 'object') return 'gateway_error';
  const {code,details} = error as {code?:string;details?:{status?:number}};
  const status=details?.status;
  if (code==='GATEWAY_UNAVAILABLE' && status && status>=400 && status<500 &&
      ![408,425,429].includes(status)) return 'checkout_blocked';
  if (code==='GATEWAY_UNAVAILABLE' && status && status>=400) return 'gateway_transient';
  return 'gateway_error';
}

export function reasonOf(error: unknown): string {
  if (error instanceof Error && ['TimeoutError','AbortError'].includes(error.name)) return 'timeout';
  if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' &&
    /^(P[0-9]{4}|ECONNRESET|ETIMEDOUT|ECONNREFUSED|DAVIPAY_[A-Z_]+)$/.test(error.code)) return error.code;
  return 'billing_error';
}
