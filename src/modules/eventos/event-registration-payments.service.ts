import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { RegistrationStatus } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { AppConfigService } from '@/config/app-config.service';
import { PrismaService } from '@/prisma/prisma.service';
import {
  PAYMENT_GATEWAY,
  type PaymentGateway,
} from '@/modules/card-payments/gateway/payment-gateway.types';
import { RegistrationCardPaymentResponseDto } from './dto/registration.dto';
import { EventRegistrationsService } from './event-registrations.service';

/**
 * Pago con tarjeta de una inscripción.
 *
 * Reutiliza el contrato del gateway de card-payments (`PaymentGateway`,
 * `DavipayClient`/`MockDavipayGateway`) sin editar ese módulo: crea una
 * `RegistrationPayment` con una referencia idempotente y abre la sesión de
 * checkout del proveedor. El formulario de tarjeta lo renderiza DaviPay; la API
 * nunca ve PAN, vencimiento ni CVC.
 *
 * TODO(eventos-davipay): la confirmación por webhook todavía no cierra una
 * inscripción. El webhook existente (`/webhooks/davipay`) busca únicamente
 * `BookingPayment.reference`; cuando card-payments exponga un confirmador
 * genérico (o un webhook por concepto), este servicio debe marcarla `paid` y
 * la inscripción `confirmed`. Hasta entonces el pago queda iniciado y
 * `pending`. Además, el arreglo de unidades COP del PR #59 aplica al cliente
 * DaviPay; sin él, un monto COP no es apto para producción.
 */
@Injectable()
export class EventRegistrationPaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(PAYMENT_GATEWAY)
    private readonly gateway: PaymentGateway,
    private readonly config: AppConfigService,
    private readonly registrations: EventRegistrationsService,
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

    const gatewayConfig = this.config.davipayConfig;
    if (!gatewayConfig) {
      throw new AppError(
        503,
        'CARD_PAYMENTS_DISABLED',
        'El pago con tarjeta no está habilitado.',
      );
    }

    // Reintentar "pagar" no debe abrir dos cobros: se reutiliza el intento vivo.
    const existing = await this.prisma.registrationPayment.findFirst({
      where: {
        registrationId,
        status: 'pending',
        providerSessionId: { not: null },
      },
      orderBy: { createdAt: 'desc' },
    });

    if (existing?.providerSessionId) {
      return this.toStartResponse(existing);
    }

    const reference = `evt_${randomUUID()}`;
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
