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
import { RegistrationCardPaymentResponseDto } from './dto/registration.dto';
import { EventRegistrationsService } from './event-registrations.service';

/**
 * Prefijo de las referencias de inscripción. Las reservas usan `cp_`: el
 * prefijo es lo que impide que un webhook cierre un cobro del otro concepto.
 */
export const REGISTRATION_REFERENCE_PREFIX = 'evt_';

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
  provider_transaction_id: string | null;
  amount_minor: bigint;
  currency: string;
  registration_status: RegistrationStatus;
  paid_at: Date | null;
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

    this.requireGatewayConfig();

    // Reintentar "pagar" no debe abrir dos cobros: se reutiliza el intento vivo.
    const existing = await this.prisma.registrationPayment.findFirst({
      where: {
        registrationId,
        status: RegistrationPaymentStatus.pending,
        providerSessionId: { not: null },
      },
      orderBy: { createdAt: 'desc' },
    });

    if (existing?.providerSessionId) {
      return this.toStartResponse(existing);
    }

    const reference = `${REGISTRATION_REFERENCE_PREFIX}${randomUUID()}`;
    const session = await this.gateway.createCheckoutSession({
      reference,
      amountMinor: registration.amountMinor,
      currency: registration.currency,
      description: `Inscripción ${registrationId}`,
      responseUrl: `${this.config.env.WEB_APP_URL}/eventos/inscripciones/${registrationId}`,
      confirmationUrl: `${this.config.apiPublicUrl}/webhooks/davipay/eventos`,
    });

    const payment = await this.prisma.registrationPayment.create({
      data: {
        registrationId,
        reference,
        providerSessionId: session.sessionId,
        amountMinor: registration.amountMinor,
        currency: registration.currency,
      },
    });

    return this.toStartResponse(payment);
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

    if (confirmation.test && !gatewayConfig.testMode) {
      throw new AppError(
        400,
        'GATEWAY_TEST_TRANSACTION',
        'Transacción de pruebas recibida en un entorno real.',
      );
    }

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
    const payment = await this.lockPayment(tx, confirmation.reference);

    if (payment.provider_transaction_id !== null) {
      return this.replay(tx, payment, confirmation);
    }

    const amountMatches =
      confirmation.amountMinor === null ||
      (confirmation.amountMinor === payment.amount_minor &&
        (confirmation.currency === null || confirmation.currency === payment.currency));

    if (confirmation.status !== 'approved') {
      return this.store(
        tx,
        payment,
        confirmation,
        STATUS_BY_GATEWAY[confirmation.status],
      );
    }

    if (!amountMatches) {
      return this.store(tx, payment, confirmation, payment.status, {
        event: 'registration_payment_amount_mismatch',
        expectedMinor: payment.amount_minor.toString(),
        receivedMinor: confirmation.amountMinor?.toString() ?? null,
      });
    }

    return this.confirmPaid(tx, payment, confirmation, now);
  }

  /**
   * Misma transacción del proveedor: reintento del webhook, no se reprocesa.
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
    if (payment.provider_transaction_id !== confirmation.providerTransactionId) {
      throw new AppError(
        409,
        'REGISTRATION_REFERENCE_REUSED',
        'La referencia ya fue confirmada por otra transacción.',
      );
    }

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
    const registrationStatus = await this.confirmRegistration(tx, payment, now);
    const confirmed = registrationStatus === RegistrationStatus.confirmed;

    return this.store(
      tx,
      payment,
      confirmation,
      confirmed ? RegistrationPaymentStatus.paid : payment.status,
      confirmed
        ? undefined
        : {
            event: 'registration_payment_unmatched',
            registrationId: payment.registration_id,
            registrationStatus,
          },
      registrationStatus,
    );
  }

  /** Bloquea el cobro por referencia; sin fila, la referencia no es nuestra. */
  private async lockPayment(
    tx: Prisma.TransactionClient,
    reference: string,
  ): Promise<LockedPayment> {
    const rows = await tx.$queryRaw<LockedPayment[]>`
      SELECT
        p.id,
        p.registration_id,
        p.status,
        p.provider_transaction_id,
        p.amount_minor,
        p.currency,
        r.status AS registration_status,
        r.paid_at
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
   */
  private async confirmRegistration(
    tx: Prisma.TransactionClient,
    payment: LockedPayment,
    now: Date,
  ): Promise<RegistrationStatus> {
    const rows = await tx.$queryRaw<
      { id: string; status: RegistrationStatus; paid_at: Date | null }[]
    >`
      SELECT id, status, paid_at
      FROM "registrations"
      WHERE id = ${payment.registration_id}::uuid
      FOR UPDATE
    `;

    const registration = rows[0];
    if (!registration) return RegistrationStatus.cancelled;
    if (registration.status !== RegistrationStatus.pending_payment) {
      return registration.status;
    }

    await tx.registration.update({
      where: { id: registration.id },
      data: {
        status: RegistrationStatus.confirmed,
        paymentMethod: PaymentMethod.card,
        paidAt: registration.paid_at ?? now,
      },
    });

    return RegistrationStatus.confirmed;
  }

  private requireGatewayConfig(): DavipayConfig {
    const gatewayConfig = this.config.davipayConfig;
    if (!gatewayConfig) {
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

function registrationPaymentNotFound(): AppError {
  return new AppError(
    404,
    'REGISTRATION_PAYMENT_NOT_FOUND',
    'La referencia no corresponde a un pago de inscripción.',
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
