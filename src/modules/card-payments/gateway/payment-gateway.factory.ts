import { AppError } from '@/common/errors/app-error';
import type { AppConfigService } from '@/config/app-config.service';
import { DavipayClient } from './davipay.client';
import { LiveCheckoutGateway } from './gateway-checkout.guard';
import { MockDavipayGateway } from './mock-davipay.gateway';
import type { PaymentGateway } from './payment-gateway.types';

/**
 * Last-resort gateway when the credentials are absent. Nothing should reach it
 * because the service checks the configuration first, but it keeps a context
 * bootable in environments where card payments are not configured.
 */
export class DisabledGateway implements PaymentGateway {
  private unavailable(): never {
    throw new AppError(
      503,
      'CARD_PAYMENTS_DISABLED',
      'El pago con tarjeta no está habilitado.',
    );
  }

  createCheckoutSession(): Promise<never> {
    return Promise.resolve(this.unavailable());
  }

  parseConfirmation(): never {
    return this.unavailable();
  }

  verifyConfirmation(): Promise<never> {
    return Promise.resolve(this.unavailable());
  }
}

/**
 * Única regla de selección de la pasarela.
 *
 * Vive fuera de los módulos para que el arranque web y un contexto de CLI
 * (por ejemplo el cobro diario de suscripciones) elijan exactamente el mismo
 * adaptador: sin credenciales se falla cerrado, con `DAVIPAY_USE_MOCK` se usa
 * el doble determinista y con credenciales reales el cliente REST, envuelto en
 * la comprobación que impide abrir un checkout que el webhook no podría
 * autenticar.
 */
export function createPaymentGateway(config: AppConfigService): PaymentGateway {
  const davipay = config.davipayConfig;
  if (!davipay) return new DisabledGateway();
  if (config.davipayUseMock) return new MockDavipayGateway(davipay);
  return new LiveCheckoutGateway(new DavipayClient(davipay), davipay);
}
