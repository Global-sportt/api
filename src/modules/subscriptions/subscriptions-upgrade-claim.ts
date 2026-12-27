import { randomUUID } from 'node:crypto';
import {
  SubscriptionChargeStatus,
  SubscriptionQuoteStatus,
  SubscriptionStatus,
  type Prisma,
  type SubscriptionQuote,
} from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import type { PrismaService } from '@/prisma/prisma.service';
import { quoteRemainingCycle } from './billing-cycle';
import { lockChargeRow, lockSubscription } from './payment-reservation';
import { requirePaidPlan, type Periodicity } from './plan-catalog';
import {
  logSubscriptionEvent,
  SUBSCRIPTION_INCLUDE,
  type SubscriptionRecord,
} from './subscriptions.support';

/**
 * Reclamación del ascenso antes de la pasarela.
 *
 * `confirmUpgrade` leía el estado, abría el checkout y recién después escribía:
 * dos solicitudes del mismo ciclo (dos cotizaciones, o el doble clic de una)
 * pasaban el chequeo, cada una abría su sesión externa y la última en escribir
 * dejaba dos cobros vivos y un estado que ya no correspondía a la cotización
 * que se había confirmado.
 *
 * Aquí el intento se reclama dentro de una transacción corta que serializa por
 * (suscripción, ciclo) con `pg_advisory_xact_lock`, releyendo cotización,
 * suscripción y cobros bajo el lock. La llamada al proveedor queda FUERA de esa
 * transacción: se reclama sin sesión, se abre el checkout y se guarda la sesión
 * con una actualización condicional. Un fallo del proveedor libera el reclamo
 * para que el reintento sea posible; un reclamo abandonado se reutiliza con la
 * misma referencia después de su ventana.
 *
 * Las escrituras son condicionales: ninguna mueve una cotización o un cobro que
 * ya alcanzó un estado final (confirmada, pagada, rechazada).
 *
 * Las salidas de dominio que además escriben —caducar la cotización, cerrar un
 * intento que ya no puede cobrarse— se devuelven desde la transacción y se
 * lanzan después del commit. Lanzarlas dentro deshacía su propia escritura con
 * el rollback: la cotización caducada seguía `pending` y el intento abandonado
 * seguía bloqueando el ciclo. Los errores inesperados siguen lanzándose dentro:
 * ahí el rollback es justo lo que se quiere.
 */

/** Ventana durante la cual un reclamo sin sesión pertenece a la petición que lo tomó. */
export const UPGRADE_CLAIM_TTL_MS = 60_000;

/** Namespace del advisory lock: aísla esta reclamación de otros locks del esquema. */
const UPGRADE_LOCK_NAMESPACE = 'subscriptions:upgrade';

/** Cliente mínimo para tomar el lock dentro de una transacción. */
type UpgradeLockClient = Pick<Prisma.TransactionClient, '$executeRaw'>;

/**
 * Serializa la reclamación de un ascenso del ciclo indicado.
 *
 * La clave incluye la suscripción y el inicio del ciclo: ascensos de ciclos
 * distintos no se bloquean entre sí y el pago de un período (sin cotización)
 * tampoco participa de este lock.
 */
export async function lockUpgradeCycle(
  client: UpgradeLockClient,
  subscriptionId: string,
  periodStart: Date,
): Promise<void> {
  const key = `${UPGRADE_LOCK_NAMESPACE}:${subscriptionId}:${periodStart.toISOString()}`;
  await client.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
}

/** Datos de la cotización que se persiste junto con su evento, en una transacción. */
export interface UpgradeQuoteDraft {
  subscriptionId: string;
  actorId: string;
  fromPlanId: string;
  toPlanId: string;
  amountMinor: bigint;
  currency: string;
  periodStart: Date;
  periodEnd: Date;
  remainingDays: number;
  expiresAt: Date;
  /** Instante exacto con el que se prorrateó: la confirmación vuelve a él. */
  pricedAt: Date;
}

/**
 * Crea la cotización, expira las anteriores y registra el evento en la misma
 * transacción, con el lock del ciclo tomado antes de leer el estado vigente: una
 * cotización nueva no puede colarse entre la revalidación y el reclamo de otra
 * petición que ya está confirmando.
 */
export async function createUpgradeQuote(
  prisma: PrismaService,
  draft: UpgradeQuoteDraft,
): Promise<SubscriptionQuote> {
  return prisma.$transaction(async (tx) => {
    await lockUpgradeCycle(tx, draft.subscriptionId, draft.periodStart);

    const created = await tx.subscriptionQuote.create({
      data: {
        subscriptionId: draft.subscriptionId,
        fromPlanId: draft.fromPlanId,
        toPlanId: draft.toPlanId,
        amountMinor: draft.amountMinor,
        currency: draft.currency,
        periodStart: draft.periodStart,
        periodEnd: draft.periodEnd,
        remainingDays: draft.remainingDays,
        expiresAt: draft.expiresAt,
        // El instante de prorrateo se persiste: la confirmación deriva el
        // importe de esta columna, no del reloj de la base ni del de la
        // confirmación.
        createdAt: draft.pricedAt,
      },
    });

    // Una sola cotización viva por ascenso: dos válidas para el mismo ciclo
    // dejarían abrir dos checkouts del mismo ascenso.
    await tx.subscriptionQuote.updateMany({
      where: {
        subscriptionId: draft.subscriptionId,
        status: SubscriptionQuoteStatus.pending,
        NOT: { id: created.id },
      },
      data: { status: SubscriptionQuoteStatus.expired },
    });

    await logSubscriptionEvent(
      tx,
      draft.subscriptionId,
      'upgrade_quoted',
      draft.actorId,
      {
        quoteId: created.id,
        toPlanId: draft.toPlanId,
        amountMinor: draft.amountMinor.toString(),
        remainingDays: draft.remainingDays,
      },
    );

    return created;
  });
}

/** Cobro reclamado por esta petición (todavía sin sesión del proveedor). */
export interface UpgradeClaimCharge {
  id: string;
  reference: string;
  /**
   * Instante con el que esta petición tomó el reclamo. La liberación y el
   * guardado de la sesión lo exigen en su `where`: la respuesta tardía de una
   * petición cuyo reclamo ya venció y fue retomado por otra —misma fila, misma
   * referencia— no puede borrar ni pisar el intento vigente.
   */
  claimedAt: Date;
}

/**
 * Resultado de la reclamación: `claimed` es un intento propio que debe abrir el
 * checkout fuera de la transacción; `replay` es un intento ya abierto que solo
 * se devuelve.
 */
export type UpgradeClaim =
  | { kind: 'claimed'; quote: SubscriptionQuote; charge: UpgradeClaimCharge }
  | {
      kind: 'replay';
      quote: SubscriptionQuote;
      charge: { id: string; reference: string; checkoutSessionId: string };
    };

/**
 * Salida de dominio que ya escribió dentro de la transacción. Se devuelve para
 * lanzarla después del commit: el estado que deja (cotización caducada, intento
 * cerrado) tiene que persistir aunque la petición termine en 409.
 */
type ClaimRejection = { kind: 'rejected'; error: AppError };

type ClaimOutcome = UpgradeClaim | ClaimRejection;

export interface UpgradeClaimInput {
  subscriptionId: string;
  actorId: string;
  quoteId: string;
  now: Date;
}

/**
 * Bloquea los cobros de ascenso vivos de la suscripción antes que el contrato:
 * la reclamación los cierra o los retoma dentro de la transacción, y el webhook
 * de la pasada diaria los bloquea primero (orden común del módulo, ver
 * `payment-reservation.ts`). Se ordenan por identificador para que dos
 * reclamaciones del mismo contrato tomen siempre el mismo orden. El cargo que
 * nace en esta transacción no participa: nadie más puede verlo antes del commit.
 */
async function lockOwnedQuoteCharges(
  tx: Prisma.TransactionClient,
  subscriptionId: string,
): Promise<void> {
  const owned = await tx.subscriptionCharge.findMany({
    where: { subscriptionId, status: SubscriptionChargeStatus.pending, quoteId: { not: null } },
    select: { id: true },
    orderBy: { id: 'asc' },
  });
  for (const charge of owned) await lockChargeRow(tx, charge.id);
}

/**
 * Reclama el intento de ascenso de la cotización, releyendo y revalidando
 * cotización, ciclo, plan y cobros dentro del lock de (suscripción, ciclo).
 *
 * Devuelve sin sesión cuando el intento es nuevo (o cuando se reutiliza uno
 * abandonado, con la misma referencia que ya conoce el proveedor). Lanza 409
 * cuando otro intento del mismo ciclo sigue vivo: el perdedor de la carrera no
 * abre una segunda sesión externa.
 *
 * Los 409 que además escriben se lanzan después del commit: ver `ClaimOutcome`.
 */
export async function claimUpgradeAttempt(
  prisma: PrismaService,
  input: UpgradeClaimInput,
): Promise<UpgradeClaim> {
  // Lectura previa solo para conocer el ciclo con el que se serializa; la
  // revalidación autoritativa ocurre dentro del lock.
  const hint = await requireQuote(prisma, input.quoteId, input.subscriptionId);

  const outcome = await prisma.$transaction<ClaimOutcome>(async (tx) => {
    await lockOwnedQuoteCharges(tx, input.subscriptionId);
    await lockUpgradeCycle(tx, input.subscriptionId, hint.periodStart);

    // El webhook de la pasada diaria es el otro escritor del plan: sin este
    // bloqueo puede aplicar `paid` y reescribir `subscription.plan_id` entre la
    // lectura del contrato y el reclamo, y la cotización se cobraría contra un
    // plan que ya no es el vigente. `FOR UPDATE` sobre la fila de la
    // suscripción serializa ambos caminos (el UPDATE del webhook espera).
    await lockSubscription(tx, input.subscriptionId);

    const subscription = await requireSubscriptionById(tx, input.subscriptionId);
    const quote = await requireQuote(tx, input.quoteId, input.subscriptionId);

    if (quote.status === SubscriptionQuoteStatus.confirmed) {
      return resolveConfirmedQuote(tx, subscription, quote, input.now);
    }

    // Caducarla es parte de la respuesta: si el 409 saliera de aquí dentro, el
    // rollback devolvería la cotización a `pending` y volvería a aceptarse.
    const unpayable = await expireQuoteIfUnpayable(tx, quote, input.now);
    if (unpayable !== null) return { kind: 'rejected', error: unpayable };

    assertUpgradeContract(subscription, quote, input.now);
    await supersedeStaleUpgrades(tx, subscription.id, quote, input.now);

    await claimQuoteRow(tx, quote, input.now);

    const charge = await tx.subscriptionCharge.create({
      data: {
        subscriptionId: subscription.id,
        quoteId: quote.id,
        attempt: 1,
        reference: `sub_${randomUUID()}`,
        amountMinor: quote.amountMinor,
        currency: quote.currency,
        // El instante del reclamo se persiste: la ventana para reintentar un
        // intento sin sesión se mide contra este reloj, no contra el de la base.
        createdAt: input.now,
        updatedAt: input.now,
      },
      select: { id: true, reference: true },
    });

    await logSubscriptionEvent(
      tx,
      subscription.id,
      'upgrade_confirmed',
      input.actorId,
      {
        quoteId: quote.id,
        toPlanId: quote.toPlanId,
        amountMinor: quote.amountMinor.toString(),
        reference: charge.reference,
      },
    );

    return {
      kind: 'claimed',
      quote,
      charge: { id: charge.id, reference: charge.reference, claimedAt: input.now },
    };
  });

  if (outcome.kind === 'rejected') throw outcome.error;
  return outcome;
}

/**
 * Libera un reclamo cuyo checkout no llegó a abrirse.
 *
 * El fallo del proveedor no puede dejar el ciclo bloqueado ni gastar la
 * cotización: se borra el cobro sin sesión y la cotización vuelve a `pending`
 * para que el reintento abra un checkout nuevo. Solo toca filas en el estado
 * que este reclamo escribió, incluido su instante: si la ventana venció y otra
 * petición retomó el mismo intento —misma fila, misma referencia—, la respuesta
 * tardía no borra nada y el reclamo vigente sigue en pie.
 */
export async function releaseUpgradeClaim(
  prisma: PrismaService,
  input: UpgradeClaimCharge & {
    quoteId: string;
    subscriptionId: string;
    periodStart: Date;
  },
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    // Cargo → suscripción: el intento que se libera se bloquea antes que el
    // ciclo y el contrato, el orden común del módulo.
    if (!(await lockChargeRow(tx, input.id))) return;
    await lockUpgradeCycle(tx, input.subscriptionId, input.periodStart);

    const released = await tx.subscriptionCharge.deleteMany({
      where: {
        id: input.id,
        checkoutSessionId: null,
        status: SubscriptionChargeStatus.pending,
        updatedAt: input.claimedAt,
      },
    });

    if (released.count === 0) return;

    await tx.subscriptionQuote.updateMany({
      where: { id: input.quoteId, status: SubscriptionQuoteStatus.confirmed },
      data: { status: SubscriptionQuoteStatus.pending, confirmedAt: null },
    });
  });
}

/**
 * Guarda la sesión del proveedor sobre el cobro reclamado. La actualización es
 * condicional —estado y `updatedAt` del reclamo—: si otra petición ya guardó una
 * sesión o retomó el intento después de que esta ventana venciera, gana lo
 * persistido y esta devuelve esa sesión en lugar de pisarla.
 */
export async function saveUpgradeSession(
  prisma: PrismaService,
  charge: { id: string; claimedAt: Date },
  sessionId: string,
): Promise<string> {
  const saved = await prisma.subscriptionCharge.updateMany({
    where: {
      id: charge.id,
      checkoutSessionId: null,
      status: SubscriptionChargeStatus.pending,
      updatedAt: charge.claimedAt,
    },
    data: { checkoutSessionId: sessionId },
  });

  if (saved.count > 0) return sessionId;

  const current = await prisma.subscriptionCharge.findUnique({
    where: { id: charge.id },
    select: { checkoutSessionId: true },
  });

  if (current?.checkoutSessionId) return current.checkoutSessionId;

  throw new AppError(
    409,
    'QUOTE_NOT_PAYABLE',
    'El cobro de la cotización no se completó. Vuelve a cotizar el ascenso.',
  );
}

/**
 * Cotización ya confirmada: se devuelve su sesión, se reintenta el reclamo
 * abandonado o se cierra el intento que ya no puede cobrarse.
 *
 * Nada de lo que rechaza se lanza aquí: `failClaim` escribe estado final y el
 * 409 viaja en el resultado para lanzarse después del commit.
 */
async function resolveConfirmedQuote(
  tx: Prisma.TransactionClient,
  subscription: SubscriptionRecord,
  quote: SubscriptionQuote,
  now: Date,
): Promise<ClaimOutcome> {
  const charge = await tx.subscriptionCharge.findUnique({
    where: { quoteId: quote.id },
    select: {
      id: true,
      reference: true,
      checkoutSessionId: true,
      status: true,
      updatedAt: true,
    },
  });

  if (charge === null) return { kind: 'rejected', error: quoteAlreadyConfirmed() };

  if (charge.checkoutSessionId !== null) {
    return replayDecidedCharge(subscription, quote, charge, now);
  }

  if (charge.status !== SubscriptionChargeStatus.pending) {
    return { kind: 'rejected', error: quoteNotPayable() };
  }

  const fresh = now.getTime() - charge.updatedAt.getTime() < UPGRADE_CLAIM_TTL_MS;
  if (fresh) return { kind: 'rejected', error: upgradeCheckoutPending() };

  // Reclamo abandonado: se reutiliza la misma fila y la misma referencia, que
  // es la factura que el proveedor ya conoce, después de revalidar el contrato.
  try {
    assertQuoteNotExpired(quote, now);
    assertUpgradeContract(subscription, quote, now);
  } catch (error) {
    // El intento que ya no puede cobrarse se cierra DENTRO de la transacción y
    // el 409 se lanza después del commit: lanzarlo aquí deshacía el `failed` y
    // el intento abandonado seguía en `pending`, bloqueando el ciclo para
    // siempre. Un error que no es de dominio sigue lanzándose dentro: ahí el
    // rollback es lo correcto.
    if (!(error instanceof AppError)) throw error;
    await failClaim(tx, charge.id);
    return { kind: 'rejected', error };
  }

  await tx.subscriptionCharge.update({
    where: { id: charge.id },
    data: { updatedAt: now },
  });

  return {
    kind: 'claimed',
    quote,
    charge: { id: charge.id, reference: charge.reference, claimedAt: now },
  };
}

/** Sesión ya guardada: solo se repite si el cobro sigue pendiente. */
function replayDecidedCharge(
  subscription: SubscriptionRecord,
  quote: SubscriptionQuote,
  charge: {
    id: string;
    reference: string;
    checkoutSessionId: string | null;
    status: SubscriptionChargeStatus;
  },
  now: Date,
): ClaimOutcome {
  if (charge.status === SubscriptionChargeStatus.paid) {
    return {
      kind: 'rejected',
      error: new AppError(
        409,
        'QUOTE_ALREADY_APPLIED',
        'La cotización ya se pagó y el plan está aplicado.',
      ),
    };
  }

  if (charge.status !== SubscriptionChargeStatus.pending) {
    return { kind: 'rejected', error: quoteNotPayable() };
  }

  // El replay devuelve una sesión ya abierta, pero el contrato pudo cambiar
  // mientras tanto (la sede bajó de plan, el ciclo terminó, la suscripción
  // venció): se revalida contra la fila ya bloqueada antes de repetir la sesión.
  // El TTL de la cotización no interviene: la sesión que el proveedor ya abrió
  // se repite mientras el contrato siga siendo el mismo. Un cobro `paid` sale
  // arriba y no llega aquí.
  assertUpgradeContract(subscription, quote, now, { allowExpiredQuote: true });

  return {
    kind: 'replay',
    quote,
    charge: {
      id: charge.id,
      reference: charge.reference,
      checkoutSessionId: charge.checkoutSessionId as string,
    },
  };
}

/**
 * Un reclamo sin sesión que ya no puede cobrarse queda `failed` —estado final—
 * para no bloquear el ciclo con un intento que nunca abrirá checkout.
 */
async function failClaim(tx: Prisma.TransactionClient, chargeId: string): Promise<void> {
  await tx.subscriptionCharge.updateMany({
    where: { id: chargeId, checkoutSessionId: null, status: SubscriptionChargeStatus.pending },
    data: { status: SubscriptionChargeStatus.failed },
  });
}

/** Pasa la cotización de `pending` a `confirmed`; si otro la movió, 409. */
async function claimQuoteRow(
  tx: Prisma.TransactionClient,
  quote: SubscriptionQuote,
  now: Date,
): Promise<void> {
  const claimed = await tx.subscriptionQuote.updateMany({
    where: { id: quote.id, status: SubscriptionQuoteStatus.pending },
    data: { status: SubscriptionQuoteStatus.confirmed, confirmedAt: now },
  });

  if (claimed.count === 0) throw quoteExpired();
}

/**
 * La cotización sigue vigente y sin consumir. Si ya no lo está, se marca
 * `expired` —estado final— y se devuelve el 409 que el llamador lanzará después
 * del commit: lanzarlo aquí deshacía la expiración y la cotización caducada
 * volvía a `pending`, aceptándose en el siguiente intento.
 *
 * La expiración solo toca filas `pending`: una cotización confirmada es estado
 * final y no se sobrescribe.
 */
async function expireQuoteIfUnpayable(
  tx: Prisma.TransactionClient,
  quote: SubscriptionQuote,
  now: Date,
): Promise<AppError | null> {
  if (quote.status === SubscriptionQuoteStatus.pending && !isExpired(quote, now)) {
    return null;
  }

  await tx.subscriptionQuote.updateMany({
    where: { id: quote.id, status: SubscriptionQuoteStatus.pending },
    data: { status: SubscriptionQuoteStatus.expired },
  });

  return quoteExpired();
}

/**
 * El contrato de la cotización no cambió: mismo ciclo abierto, mismo plan de
 * origen, suscripción activa y el importe del instante cotizado. El importe se
 * recalcula con `createdAt`, no con el reloj de la confirmación, así que una
 * cotización válida no se encarece ni se abarata por esperar.
 *
 * `allowExpiredQuote` es solo para repetir una sesión ya abierta: el cobro
 * pendiente sigue siendo el mismo contrato aunque el TTL de la cotización haya
 * vencido, y el intento ya no se puede reemplazar por otro. Un ciclo terminado o
 * un plan distinto siguen invalidando el replay. Una sesión nueva (reclamo) exige
 * la cotización vigente.
 */
function assertUpgradeContract(
  subscription: SubscriptionRecord,
  quote: SubscriptionQuote,
  now: Date,
  options: { allowExpiredQuote?: boolean } = {},
): void {
  if (options.allowExpiredQuote === true) assertCycleNotEnded(quote, now);
  else assertQuoteNotExpired(quote, now);

  if (subscription.status !== SubscriptionStatus.active) {
    throw new AppError(
      409,
      'SUBSCRIPTION_NOT_ACTIVE',
      'Solo una suscripción activa puede promover de plan.',
    );
  }

  const sameCycle =
    subscription.currentPeriodStart?.getTime() === quote.periodStart.getTime() &&
    subscription.currentPeriodEnd?.getTime() === quote.periodEnd.getTime();
  if (!sameCycle || subscription.planId !== quote.fromPlanId) {
    throw new AppError(
      409,
      'QUOTE_OUTDATED',
      'La cotización ya no coincide con el ciclo. Vuelve a cotizar.',
    );
  }

  const expected = quoteRemainingCycle({
    currentPriceMinor: subscription.priceMinor,
    targetPriceMinor:
      requirePaidPlan(quote.toPlanId).prices[subscription.periodicity as Periodicity],
    periodStart: quote.periodStart,
    periodEnd: quote.periodEnd,
    now: quote.createdAt,
  });

  if (expected.amountMinor !== quote.amountMinor) {
    throw new AppError(
      409,
      'QUOTE_OUTDATED',
      'La cotización ya no coincide con el ciclo. Vuelve a cotizar.',
    );
  }
}

/** Un ciclo que ya terminó no se prorratea: el plan nuevo se contrata al renovar. */
function assertCycleNotEnded(quote: SubscriptionQuote, now: Date): void {
  if (quote.periodEnd.getTime() <= now.getTime()) {
    throw new AppError(
      409,
      'CYCLE_ALREADY_ENDED',
      'El ciclo cotizado ya terminó: el plan nuevo se contrata al renovar.',
    );
  }
}

/** El ciclo sigue abierto y su cotización también dentro del TTL. */
function assertQuoteNotExpired(quote: SubscriptionQuote, now: Date): void {
  assertCycleNotEnded(quote, now);

  if (isExpired(quote, now)) throw quoteExpired();
}

function isExpired(quote: SubscriptionQuote, now: Date): boolean {
  return quote.expiresAt.getTime() <= now.getTime();
}

/**
 * Un solo intento vivo por ciclo. Se filtra por el ciclo de la cotización:
 * una sesión impaga de un ciclo anterior no congela el ascenso vigente, y un
 * cobro de período (sin cotización) no participa.
 *
 * Un intento que ya no puede cobrarse —sin sesión, fuera de la ventana del
 * reclamo y con su cotización caducada— se cierra aquí (`failed`) en lugar de
 * bloquear el ciclo: si no, la cotización nueva del mismo ciclo nace muerta
 * detrás de un intento que nunca abrirá checkout. Un intento que aún puede
 * cobrar (sesión abierta, ventana viva o cotización vigente) sí bloquea.
 *
 * El cierre es condicional a la versión leída (`updatedAt` por fila): una
 * respuesta tardía del intento anterior puede guardar su sesión entre la
 * lectura y esta escritura. En ese caso el `updateMany` cierra menos filas que
 * las leídas y la petición rechaza —rollback incluido— en vez de reclamar un
 * ciclo que quedó con dos intentos vivos.
 */
async function supersedeStaleUpgrades(
  tx: Prisma.TransactionClient,
  subscriptionId: string,
  quote: SubscriptionQuote,
  now: Date,
): Promise<void> {
  const others = await tx.subscriptionCharge.findMany({
    where: {
      subscriptionId,
      status: SubscriptionChargeStatus.pending,
      quoteId: { not: null },
      NOT: { quoteId: quote.id },
      quote: { periodStart: quote.periodStart, periodEnd: quote.periodEnd },
    },
    select: {
      id: true,
      checkoutSessionId: true,
      updatedAt: true,
      quote: { select: { status: true, expiresAt: true } },
    },
  });

  if (others.length === 0) return;

  if (others.some((charge) => isLiveUpgrade(charge, now))) {
    throw upgradeAlreadyInProgress();
  }

  const closed = await tx.subscriptionCharge.updateMany({
    where: {
      id: { in: others.map((charge) => charge.id) },
      checkoutSessionId: null,
      status: SubscriptionChargeStatus.pending,
      OR: others.map(({ id, updatedAt }) => ({ id, updatedAt })),
    },
    data: { status: SubscriptionChargeStatus.failed },
  });

  // Una sola fila fuera del estado leído significa que otra petición la movió
  // —le guardó una sesión o la retomó— y el ciclo ya no está libre.
  if (closed.count !== others.length) throw upgradeAlreadyInProgress();
}

/** Un intento anterior sigue pudiendo cobrarse: sesión abierta, ventana viva o cotización vigente. */
function isLiveUpgrade(
  charge: {
    checkoutSessionId: string | null;
    updatedAt: Date;
    quote: { status: SubscriptionQuoteStatus; expiresAt: Date } | null;
  },
  now: Date,
): boolean {
  if (charge.checkoutSessionId !== null) return true;
  if (now.getTime() - charge.updatedAt.getTime() < UPGRADE_CLAIM_TTL_MS) return true;

  if (charge.quote === null) return false;
  return (
    charge.quote.status !== SubscriptionQuoteStatus.expired &&
    charge.quote.expiresAt.getTime() > now.getTime()
  );
}

/** Cotización de la suscripción o 404. */
async function requireQuote(
  client: Pick<PrismaService, 'subscriptionQuote'>,
  quoteId: string,
  subscriptionId: string,
): Promise<SubscriptionQuote> {
  const quote = await client.subscriptionQuote.findFirst({
    where: { id: quoteId, subscriptionId },
  });

  if (!quote) {
    throw new AppError(404, 'QUOTE_NOT_FOUND', 'La cotización no existe.');
  }

  return quote;
}

/** Suscripción vigente por id, leída dentro del lock. */
async function requireSubscriptionById(
  tx: Prisma.TransactionClient,
  subscriptionId: string,
): Promise<SubscriptionRecord> {
  const subscription = await tx.subscription.findUnique({
    where: { id: subscriptionId },
    include: SUBSCRIPTION_INCLUDE,
  });

  if (!subscription) {
    throw new AppError(404, 'SUBSCRIPTION_NOT_FOUND', 'La sede no tiene una suscripción.');
  }

  return subscription;
}

function quoteExpired(): AppError {
  return new AppError(
    409,
    'QUOTE_EXPIRED',
    'La cotización caducó. Vuelve a cotizar el ascenso.',
  );
}

function quoteAlreadyConfirmed(): AppError {
  return new AppError(
    409,
    'QUOTE_ALREADY_CONFIRMED',
    'La cotización ya fue confirmada.',
  );
}

function quoteNotPayable(): AppError {
  return new AppError(
    409,
    'QUOTE_NOT_PAYABLE',
    'El cobro de la cotización no se completó. Vuelve a cotizar el ascenso.',
  );
}

function upgradeCheckoutPending(): AppError {
  return new AppError(
    409,
    'UPGRADE_CHECKOUT_PENDING',
    'El checkout del ascenso se está abriendo. Reintenta en unos segundos.',
  );
}

function upgradeAlreadyInProgress(): AppError {
  return new AppError(
    409,
    'UPGRADE_ALREADY_IN_PROGRESS',
    'Ya hay un ascenso con el pago abierto. Termínalo o espera a que caduque.',
  );
}
