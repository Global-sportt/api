import { AppError } from '@/common/errors/app-error';
import type { DavipayConfig } from '@/config/app-config.service';
import type {
  CheckoutSession,
  CreateCheckoutSessionInput,
  PaymentGateway,
} from './payment-gateway.types';

/** Lo único que decide si se puede cobrar de verdad. */
export type CheckoutConfiguration = Pick<
  DavipayConfig,
  'testMode' | 'validationBaseUrl'
>;

/**
 * Un checkout real sin `DAVIPAY_VALIDATION_BASE_URL` abre un cobro que el
 * webhook nunca podrá autenticar: el cliente paga y la reserva, la inscripción
 * o el plan no se confirman. El modo de pruebas y el doble determinista quedan
 * permitidos (desarrollo y e2e local, sin dinero real).
 */
export function canOpenLiveCheckout(
  configuration: CheckoutConfiguration,
): boolean {
  return configuration.testMode || configuration.validationBaseUrl !== null;
}

/**
 * Adaptador que falla cerrado al abrir sesiones de cobro real.
 *
 * La comprobación vive aquí —el único punto por el que se crea una sesión— y no
 * en la selección del adaptador: `parseConfirmation` y `verifyConfirmation` se
 * siguen delegando, así que los avisos de cobros ya emitidos se procesan
 * aunque las altas estén deshabilitadas.
 */
export class LiveCheckoutGateway implements PaymentGateway {
  constructor(
    private readonly inner: PaymentGateway,
    private readonly configuration: CheckoutConfiguration,
  ) {}

  async createCheckoutSession(
    input: CreateCheckoutSessionInput,
  ): Promise<CheckoutSession> {
    if (!canOpenLiveCheckout(this.configuration)) {
      throw new AppError(
        503,
        'GATEWAY_VALIDATION_UNCONFIGURED',
        'El cobro con tarjeta está deshabilitado: falta configurar la validación de la pasarela.',
      );
    }

    return this.inner.createCheckoutSession(input);
  }

  parseConfirmation(payload: Record<string, unknown>) {
    return this.inner.parseConfirmation(payload);
  }

  verifyConfirmation(confirmation: Parameters<PaymentGateway['verifyConfirmation']>[0]) {
    return this.inner.verifyConfirmation(confirmation);
  }
}
