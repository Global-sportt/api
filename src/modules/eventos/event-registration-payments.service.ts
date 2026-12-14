import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  PaymentMethod,
  Prisma,
  RegistrationPaymentStatus,
  RegistrationStatus,
} from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { AppLogger } from '@/common/logging/app-logger.service';
import { AppConfigService, type DavipayConfig } from '@/config/app-config.service';
import { PrismaService } from '@/prisma/prisma.service';
import {
  PAYMENT_GATEWAY,
  type PaymentGateway,
} from '@/modules/card-payments/gateway/payment-gateway.types';
import type {
  GatewayConfirmation,
  GatewayPaymentStatus,
} from '@/modules/card-payments/gateway/davipay.protocol';
import { requireAuthenticGatewayResult } from '@/modules/card-payments/gateway/gateway-confirmation.guard';
import { assertCheckoutConfigured } from '@/modules/card-payments/gateway/gateway-checkout.guard';
import { RegistrationCardPaymentResponseDto } from './dto/registration.dto';
import { EventRegistrationsService } from './event-registrations.service';

/**
 * Prefijo de las referencias de inscripción. Las reservas usan `cp_`: el
 * prefijo es lo que impide que un webhook cierre un cobro del otro concepto.
 */
export const REGISTRATION_REFERENCE_PREFIX = 'evt_';

/**
 * Ventana durante la cual un intento sin sesión de checkout se considera en
 * vuelo. Pasada la ventana se da por abandonado (proceso caído antes de
 * guardar la sesión) y otro intento puede reutilizar la misma fila.
 */
export const PAYMENT_CLAIM_TTL_MS = 60_000;

/** Namespace del bloqueo por inscripción (advisory lock de Postgres). */
const PAYMENT_LOCK_NAMESPACE = 'registration-payment';

/** Prefijo del candado, separado del id para normalizar la UUID en SQL. */
const PAYMENT_LOCK_PREFIX = `${PAYMENT_LOCK_NAMESPACE}:`;

const STATUS_BY_GATEWAY: Record<GatewayPaymentStatus, RegistrationPaymentStatus> = {
  approved: RegistrationPaymentStatus.paid,
  declined: RegistrationPaymentStatus.declined,
  pending: RegistrationPaymentStatus.pending,
  failed: RegistrationPaymentStatus.failed,
};

export interface RegistrationPaymentConfirmation {
  reference: string;
  paymentStatus: RegistrationPaymentStatus;
  registrationStatus: RegistrationStatus | null;
  alreadyProcessed: boolean;
}

/** Fila bloqueada de `registration_payments` junto al estado de su inscripción. */
interface LockedPayment {
  id: string;
  registration_id: string;
  status: RegistrationPaymentStatus;
  provider_session_id: string | null;
  provider_ref: string | null;
  provider_transaction_id: string | null;
  amount_minor: bigint;
  currency: string;
  registration_status: RegistrationStatus;
}

/**
 * Fila de la inscripción leída con `FOR UPDATE` dentro de la transacción de la
 * confirmación. Es la fuente de los datos del aviso de conciliación: el `JOIN`
 * de `lockPayment` puede traer el snapshot anterior al pago manual que la
 * confirmó.
 */
interface LockedRegistration {
  id: string;
  status: RegistrationStatus;
  payment_method: PaymentMethod | null;
  paid_at: Date | null;
}

/** Intento de cobro reclamado para una inscripción. */
interface PaymentAttempt {
  id: string;
  reference: string;
  providerSessionId: string | null;
  amountMinor: bigint;
  currency: string;
}

/**
 * Pago con tarjeta de una inscripción y su confirmación por webhook.
 *
 * Reutiliza el contrato del gateway de card-payments (`PaymentGateway`,
 * `DavipayClient`/`MockDavipayGateway`) sin editar ese módulo: crea una
 * `RegistrationPayment` con una referencia idempotente y abre la sesión de
 * checkout del proveedor. El formulario de tarjeta lo renderiza DaviPay; la API
 * nunca ve PAN, vencimiento ni CVC.
 *
 * La confirmación llega a `POST|GET /webhooks/davipay/eventos` y aplica las
 * mismas validaciones que el webhook de reservas: firma y comercio del payload
 * (`x_signature` sobre `customerId`/`pKey`, vía `parseConfirmation`),
 * referencia existente, moneda y monto conciliados, y un único cobro por
 * transacción del proveedor. El éxito nunca se acepta desde el cliente: la
 * inscripción se confirma dentro de la transacción que bloquea el cobro y la
 * inscripción (`SELECT … FOR UPDATE`), así que dos confirmaciones simultáneas
 * no pueden confirmar dos veces.
 *
 * Unidades: `toGatewayAmount`/`fromGatewayAmount` (card-totals) usan exponente 0
 * para COP, así que el monto de la inscripción viaja en pesos enteros y vuelve
 * igual; no hay `/100` que aplicar ni reintroducir.
 *
 * Límite del contrato del proveedor: la firma cubre `customerId`, `pKey`,
 * `x_ref_payco`, `x_transaction_id`, `x_amount` y `x_currency_code`, pero **no**
 * `x_id_invoice` (la referencia) ni `x_response` (el estado). Por eso el cobro
 * se ata al aviso con lo que sí está firmado: monto y moneda exactos, y una
 * transacción/`ref_payco` que la base acepta para un solo cobro (`@unique`); el
 * estado solo confirma cuando es `approved`. Un emisor que tenga un payload
 * firmado válido del mismo monto podría redirigirlo a otra referencia de
 * inscripción: cerrar ese hueco exige que el proveedor firme también la factura
 * y el estado (cambio de contrato), no un cambio en esta API.
 */
@Injectable()
export class EventRegistrationPaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(PAYMENT_GATEWAY)
    private readonly gateway: PaymentGateway,
    private readonly config: AppConfigService,
    private readonly registrations: EventRegistrationsService,
    private readonly logger: AppLogger,
  ) {}

  async startCard(
    actorId: string,
    registrationId: string,
  ): Promise<RegistrationCardPaymentResponseDto> {
    const registration = await this.registrations.assertPayer(
      actorId,
      registrationId,
    );

    if (registration.status === RegistrationStatus.confirmed) {
      throw new AppError(
        409,
        'ALREADY_PAID',
        'La inscripción ya está confirmada.',
      );
    }

    if (registration.status !== RegistrationStatus.pending_payment) {
      throw new AppError(
        409,
        'REGISTRATION_CLOSED',
        'La inscripción está cerrada y no admite pagos.',
      );
    }

    if (registration.amountMinor === 0n) {
      throw new AppError(
        409,
        'REGISTRATION_FREE',
        'La inscripción no tiene costo y no requiere pago.',
      );
    }

    const gatewayConfig = this.requireGatewayConfig();
    // Antes de reclamar el intento: un cobro real sin validación configurada no
    // puede abrir checkout, y no debe dejar una fila `pending` reclamada.
    assertCheckoutConfigured(gatewayConfig);

    // Un intento por inscripción: el reclamo es atómico (bloqueo por
    // inscripción) y ocurre ANTES de abrir el checkout, así que dos peticiones
    // simultáneas no crean dos cobros ni dos sesiones. Un reintento secuencial
    // reutiliza el intento vivo con su sesión.
    const attempt = await claimPaymentAttempt(this.prisma, {
      registrationId,
      amountMinor: registration.amountMinor,
      currency: registration.currency,
      now: new Date(),
    });

    if (attempt.providerSessionId) {
      return this.toStartResponse(attempt);
    }

    const session = await this.gateway.createCheckoutSession({
      reference: attempt.reference,
      amountMinor: attempt.amountMinor,
      currency: attempt.currency,
      description: `Inscripción ${registrationId}`,
      responseUrl: `${this.config.env.WEB_APP_URL}/eventos/inscripciones/${registrationId}`,
      confirmationUrl: `${this.config.apiPublicUrl}/webhooks/davipay/eventos`,
    });

    // La fila ya existe con la referencia que viajó como factura: la sesión se
    // guarda en ella. Si la llamada falla, el intento queda sin sesión y se
    // puede reintentar cuando vence la ventana.
    await this.prisma.registrationPayment.update({
      where: { id: attempt.id },
      data: { providerSessionId: session.sessionId },
    });

    return this.toStartResponse({
      ...attempt,
      providerSessionId: session.sessionId,
    });
  }

  /**
   * Confirmación servidor a servidor de una inscripción. Endpoint público: la
   * firma es la única credencial y se verifica antes de tocar la base.
   */
  async handleConfirmation(
    payload: Record<string, unknown>,
    now: Date = new Date(),
  ): Promise<RegistrationPaymentConfirmation> {
    const gatewayConfig = this.requireGatewayConfig();
    const confirmation = this.gateway.parseConfirmation(payload);

    // Transacción de pruebas en modo real, y resultado autenticado con el
    // proveedor: la firma no cubre la factura ni el estado.
    await requireAuthenticGatewayResult(
      this.gateway,
      confirmation,
      gatewayConfig.testMode,
    );

    // Aislamiento de conceptos: esta ruta solo cierra cobros de inscripción.
    // Una referencia de reserva (`cp_…`) responde 404 sin leer nada más.
    if (!confirmation.reference.startsWith(REGISTRATION_REFERENCE_PREFIX)) {
      throw registrationPaymentNotFound();
    }

    try {
      return await this.prisma.$transaction((tx) =>
        this.applyConfirmation(tx, confirmation, now),
      );
    } catch (error) {
      throw translateReuse(error, confirmation.reference);
    }
  }

  private async applyConfirmation(
    tx: Prisma.TransactionClient,
    confirmation: GatewayConfirmation,
    now: Date,
  ): Promise<RegistrationPaymentConfirmation> {
    const payment = await lockPayment(tx, confirmation.reference);

    // La transacción firmada tiene que ser la del cobro antes de decidir nada.
    assertSameTransaction(payment, confirmation);

    // Cobro ya cerrado (pagado, rechazado o fallido): reintento del webhook,
    // idempotente. Un cobro `pending` NO cae aquí a propósito: una 'Aceptada'
    // posterior a un 'Pendiente' llega con la misma transacción, todavía no
    // confirmó nada y sí debe cerrar el pago.
    if (isFinalPayment(payment.status)) {
      return this.replay(tx, payment, confirmation);
    }

    if (confirmation.status !== 'approved') {
      return this.store(
        tx,
        payment,
        confirmation,
        STATUS_BY_GATEWAY[confirmation.status],
      );
    }

    if (!reconciles(payment, confirmation)) {
      return this.store(tx, payment, confirmation, payment.status, {
        event: 'registration_payment_amount_mismatch',
        expectedMinor: payment.amount_minor.toString(),
        expectedCurrency: payment.currency,
        receivedMinor: confirmation.amountMinor?.toString() ?? null,
        receivedCurrency: confirmation.currency,
      });
    }

    if (payment.provider_session_id === null) {
      // El cobro no llegó a abrir checkout: el aviso concilia por monto y
      // moneda firmados, pero no hay sesión que lo respalde. El dinero es real,
      // así que se confirma y queda la traza para soporte.
      this.logger.raw.warn(
        {
          event: 'registration_payment_confirmed_without_session',
          reference: confirmation.reference,
          registrationId: payment.registration_id,
        },
        'registration_payment_confirmed_without_session',
      );
    }

    return this.confirmPaid(tx, payment, confirmation, now);
  }

  /**
   * Misma transacción del proveedor sobre un cobro ya cerrado: reintento del
   * webhook, no se reprocesa.
   *
   * El estado de la inscripción se relee: la fila del cobro pudo esperar al
   * `FOR UPDATE` de otra confirmación y el `JOIN` del bloqueo trae el estado
   * del snapshot de la sentencia, que para entonces ya cambió.
   */
  private async replay(
    tx: Prisma.TransactionClient,
    payment: LockedPayment,
    confirmation: GatewayConfirmation,
  ): Promise<RegistrationPaymentConfirmation> {
    const registration = await tx.registration.findUnique({
      where: { id: payment.registration_id },
      select: { status: true },
    });

    return {
      reference: confirmation.reference,
      paymentStatus: payment.status,
      registrationStatus: registration?.status ?? payment.registration_status,
      alreadyProcessed: true,
    };
  }

  /**
   * Guarda la transacción del proveedor sin confirmar la inscripción. El monto
   * queda trazado para soporte y devolución, y el cobro no pasa a `paid`.
   */
  private async store(
    tx: Prisma.TransactionClient,
    payment: LockedPayment,
    confirmation: GatewayConfirmation,
    status: RegistrationPaymentStatus,
    warning?: Record<string, unknown>,
    registrationStatus: RegistrationStatus = payment.registration_status,
  ): Promise<RegistrationPaymentConfirmation> {
    await tx.registrationPayment.update({
      where: { id: payment.id },
      data: {
        providerRef: confirmation.providerRef,
        providerTransactionId: confirmation.providerTransactionId,
        status,
      },
    });

    if (warning) {
      this.logger.raw.warn(
        { ...warning, reference: confirmation.reference },
        String(warning.event),
      );
    }

    return {
      reference: confirmation.reference,
      paymentStatus: status,
      registrationStatus,
      alreadyProcessed: false,
    };
  }

  /** Cobro conciliado: confirma la inscripción y marca el pago como pagado. */
  private async confirmPaid(
    tx: Prisma.TransactionClient,
    payment: LockedPayment,
    confirmation: GatewayConfirmation,
    now: Date,
  ): Promise<RegistrationPaymentConfirmation> {
    const registration = await confirmRegistration(tx, payment, now);

    if (registration.transitioned) {
      return this.store(
        tx,
        payment,
        confirmation,
        RegistrationPaymentStatus.paid,
        undefined,
        registration.status,
      );
    }

    // El aviso aprobado no cerró la inscripción: otro cobro ya la pagó (pago
    // manual) o está cancelada. El dinero de la tarjeta no concilia con esa
    // inscripción, así que NO se reconcilia: la inscripción conserva método,
    // importe y fecha originales, el cobro se marca `paid_unmatched` para
    // revisión y se avisa una sola vez.
    return this.storeUnmatched(tx, payment, confirmation, registration);
  }

  /**
   * Guarda la transacción de un aviso que no concilia, marca el cobro como
   * `paid_unmatched` y emite `registration_payment_unmatched` una única vez.
   *
   * La idempotencia sale de la propia fila: el estado `paid_unmatched` es
   * final, así que un reintento del proveedor cae en `replay` y no vuelve a
   * avisar. Antes la fila quedaba `pending` y el aviso se deduplicaba por
   * `provider_transaction_id`, que un aviso previo (`Pendiente`) ya había
   * escrito: la primera aceptación se descartaba como repetida y el cobro
   * duplicado nunca se registraba.
   *
   * Los datos que viajan en el aviso son los de la inscripción leída bajo el
   * `FOR UPDATE` de esta transacción, no los del `JOIN` de `lockPayment`, cuyo
   * snapshot puede ser anterior al pago manual que la confirmó.
   */
  private async storeUnmatched(
    tx: Prisma.TransactionClient,
    payment: LockedPayment,
    confirmation: GatewayConfirmation,
    registration: LockedRegistration,
  ): Promise<RegistrationPaymentConfirmation> {
    return this.store(
      tx,
      payment,
      confirmation,
      RegistrationPaymentStatus.paid_unmatched,
      {
        event: 'registration_payment_unmatched',
        registrationId: payment.registration_id,
        registrationStatus: registration.status,
        registrationPaymentMethod: registration.payment_method,
        registrationPaidAt: registration.paid_at?.toISOString() ?? null,
        amountMinor: payment.amount_minor.toString(),
        currency: payment.currency,
        providerTransactionId: confirmation.providerTransactionId,
      },
      registration.status,
    );
  }

  private requireGatewayConfig(): DavipayConfig {
    const gatewayConfig = this.config.davipayConfig;
    // Las llaves pueden estar completas con el interruptor apagado: el pago con
    // tarjeta se habilita con `DAVIPAY_ENABLED`, igual que en card-payments.
    if (!this.config.cardPaymentsEnabled || !gatewayConfig) {
      throw new AppError(
        503,
        'CARD_PAYMENTS_DISABLED',
        'El pago con tarjeta no está habilitado.',
      );
    }

    return gatewayConfig;
  }

  private toStartResponse(payment: {
    id: string;
    reference: string;
    providerSessionId: string | null;
    amountMinor: bigint;
    currency: string;
  }): RegistrationCardPaymentResponseDto {
    const gatewayConfig = this.config.davipayConfig;

    return {
      paymentId: payment.id,
      reference: payment.reference,
      status: 'pending',
      amountMinor: payment.amountMinor.toString(),
      currency: payment.currency,
      checkout: {
        sessionId: payment.providerSessionId ?? '',
        checkoutScriptUrl: gatewayConfig?.checkoutScriptUrl ?? '',
        testMode: gatewayConfig?.testMode ?? false,
      },
    };
  }
}

interface ClaimInput {
  registrationId: string;
  amountMinor: bigint;
  currency: string;
  now: Date;
}

/**
 * Reclama el intento de cobro de una inscripción dentro de una transacción que
 * bloquea por `registrationId` (`pg_advisory_xact_lock`). Devuelve el intento
 * pendiente —con o sin sesión— o crea uno nuevo.
 *
 * - Intento con sesión: se reutiliza (reintento secuencial del jugador).
 * - Intento sin sesión y fresco: otra petición lo está abriendo → 409.
 * - Intento sin sesión y vencido: se reutiliza la misma fila y la misma
 *   referencia, que es la factura que el proveedor ya conoce.
 */
async function claimPaymentAttempt(
  prisma: PrismaService,
  input: ClaimInput,
): Promise<PaymentAttempt> {
  return prisma.$transaction(async (tx) => {
    // `pg_advisory_xact_lock` devuelve `void`: sin el cast, Prisma no puede
    // deserializar la columna y toda petición de cobro falla en Postgres real.
    //
    // El id llega con la caja que mande el cliente y PostgreSQL acepta la misma
    // UUID en mayúsculas o minúsculas, pero `hashtext` distingue mayúsculas:
    // `A1B2…` y `a1b2…` tomaban candados distintos y dos cobros concurrentes de
    // la misma inscripción no se serializaban. El paso por `uuid` normaliza a la
    // forma canónica antes de calcular la clave.
    await tx.$queryRaw`
      SELECT pg_advisory_xact_lock(
        hashtext(${PAYMENT_LOCK_PREFIX}::text || ${input.registrationId}::uuid::text)
      )::text
    `;

    const open = await tx.registrationPayment.findFirst({
      where: {
        registrationId: input.registrationId,
        status: RegistrationPaymentStatus.pending,
      },
      orderBy: { createdAt: 'desc' },
    });

    if (open?.providerSessionId) return open;

    if (open) {
      const fresh =
        input.now.getTime() - open.updatedAt.getTime() < PAYMENT_CLAIM_TTL_MS;
      if (fresh) throw paymentInProgress();

      // Renueva la ventana: el reclamo vuelve a ser exclusivo para esta
      // petición mientras abre el checkout de la misma referencia.
      return tx.registrationPayment.update({
        where: { id: open.id },
        data: { updatedAt: input.now },
      });
    }

    return tx.registrationPayment.create({
      data: {
        registrationId: input.registrationId,
        reference: `${REGISTRATION_REFERENCE_PREFIX}${randomUUID()}`,
        amountMinor: input.amountMinor,
        currency: input.currency,
      },
    });
  });
}

/** Bloquea el cobro por referencia; sin fila, la referencia no es nuestra. */
async function lockPayment(
  tx: Prisma.TransactionClient,
  reference: string,
): Promise<LockedPayment> {
  const rows = await tx.$queryRaw<LockedPayment[]>`
    SELECT
      p.id,
      p.registration_id,
      p.status,
      p.provider_session_id,
      p.provider_ref,
      p.provider_transaction_id,
      p.amount_minor,
      p.currency,
      r.status AS registration_status
    FROM "registration_payments" p
    JOIN "registrations" r ON r.id = p.registration_id
    WHERE p.reference = ${reference}
    FOR UPDATE OF p
  `;

  const payment = rows[0];
  if (!payment) throw registrationPaymentNotFound();

  return payment;
}

/**
 * Confirma la inscripción solo si sigue pendiente de pago. Una inscripción
 * ya confirmada es idempotente; una cancelada o rechazada no revive y el
 * cobro queda sin conciliar.
 *
 * Devuelve también si ESTE aviso hizo la transición: un `confirmed` que ya
 * estaba así lo pagó otro medio (pago manual), no este cobro de tarjeta, y
 * ese dinero no debe darse por conciliado.
 */
async function confirmRegistration(
  tx: Prisma.TransactionClient,
  payment: LockedPayment,
  now: Date,
): Promise<LockedRegistration & { transitioned: boolean }> {
  const rows = await tx.$queryRaw<LockedRegistration[]>`
    SELECT id, status, payment_method, paid_at
    FROM "registrations"
    WHERE id = ${payment.registration_id}::uuid
    FOR UPDATE
  `;

  const registration = rows[0];
  if (!registration) {
    return {
      id: payment.registration_id,
      status: RegistrationStatus.cancelled,
      payment_method: null,
      paid_at: null,
      transitioned: false,
    };
  }
  if (registration.status !== RegistrationStatus.pending_payment) {
    return { ...registration, transitioned: false };
  }

  const confirmedAt = registration.paid_at ?? now;

  await tx.registration.update({
    where: { id: registration.id },
    data: {
      status: RegistrationStatus.confirmed,
      paymentMethod: PaymentMethod.card,
      paidAt: confirmedAt,
    },
  });

  return {
    ...registration,
    status: RegistrationStatus.confirmed,
    payment_method: PaymentMethod.card,
    paid_at: confirmedAt,
    transitioned: true,
  };
}

/** El monto y la moneda firmados deben estar presentes y coincidir. */
function reconciles(
  payment: LockedPayment,
  confirmation: GatewayConfirmation,
): boolean {
  return (
    confirmation.amountMinor !== null &&
    confirmation.currency !== null &&
    confirmation.amountMinor === payment.amount_minor &&
    confirmation.currency === payment.currency
  );
}

/**
 * Estados del cobro ya cerrados: solo ahí es seguro responder idempotente.
 * `paid_unmatched` está aquí para que el aviso de conciliación salga una sola
 * vez y su reintento no lo repita.
 */
const FINAL_PAYMENT_STATUSES: RegistrationPaymentStatus[] = [
  RegistrationPaymentStatus.paid,
  RegistrationPaymentStatus.paid_unmatched,
  RegistrationPaymentStatus.declined,
  RegistrationPaymentStatus.failed,
];

function isFinalPayment(status: RegistrationPaymentStatus): boolean {
  return FINAL_PAYMENT_STATUSES.includes(status);
}

/**
 * La transacción firmada por el proveedor debe ser la del cobro: un cobro
 * cerrado no cambia de transacción y uno pendiente tampoco (serían dos cargos
 * para una sola factura). El desajuste no se resuelve solo: queda para
 * conciliación humana.
 */
function assertSameTransaction(
  payment: LockedPayment,
  confirmation: GatewayConfirmation,
): void {
  if (
    payment.provider_transaction_id !== null &&
    payment.provider_transaction_id !== confirmation.providerTransactionId
  ) {
    throw transactionMismatch(payment.status);
  }

  if (
    payment.provider_ref !== null &&
    confirmation.providerRef !== null &&
    payment.provider_ref !== confirmation.providerRef
  ) {
    throw transactionMismatch(payment.status);
  }
}

function registrationPaymentNotFound(): AppError {
  return new AppError(
    404,
    'REGISTRATION_PAYMENT_NOT_FOUND',
    'La referencia no corresponde a un pago de inscripción.',
  );
}

/** Otra petición está abriendo el checkout de esta inscripción. */
function paymentInProgress(): AppError {
  return new AppError(
    409,
    'REGISTRATION_PAYMENT_IN_PROGRESS',
    'Ya hay un pago en curso para esta inscripción; espera la sesión de checkout.',
  );
}

/**
 * El aviso firmado no corresponde a la transacción del cobro: un cobro cerrado
 * no cambia de transacción y uno pendiente tampoco (habría dos cargos para una
 * sola factura). Queda para conciliación humana.
 */
function transactionMismatch(status: RegistrationPaymentStatus): AppError {
  if (status === RegistrationPaymentStatus.pending) {
    return new AppError(
      409,
      'REGISTRATION_TRANSACTION_MISMATCH',
      'El cobro pendiente ya está atado a otra transacción del proveedor; queda para conciliación.',
    );
  }

  return new AppError(
    409,
    'REGISTRATION_REFERENCE_REUSED',
    'La referencia ya fue confirmada por otra transacción.',
  );
}

/**
 * `provider_ref` y `provider_transaction_id` son únicos: la misma transacción
 * del proveedor no puede cerrar dos cobros aunque cambie la referencia.
 */
function translateReuse(error: unknown, reference: string): unknown {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  ) {
    return new AppError(
      409,
      'REGISTRATION_TRANSACTION_REUSED',
      `La transacción del proveedor ya cerró otro cobro (${reference}).`,
    );
  }

  return error;
}
