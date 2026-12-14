import { AppError } from '@/common/errors/app-error';
import type { GatewayConfirmation } from './davipay.protocol';
import type { PaymentGateway } from './payment-gateway.types';

/**
 * Gate shared by every webhook that applies gateway money (bookings,
 * registrations, subscriptions).
 *
 * Two checks, in this order:
 *
 * 1. A sandbox transaction in live mode is refused: a test approval would hand
 *    out a paid plan, a confirmed booking or a free registration.
 * 2. The result is authenticated with the provider. The signature covers the
 *    transaction, the amount and the currency, but **not** the invoice
 *    (`x_id_invoice`) nor the outcome (`x_response`), so nothing may be applied
 *    from the webhook alone: a real signed transaction could name another
 *    invoice and claim any status.
 *
 * Both throw before the caller opens its transaction, so the payment row keeps
 * its previous state. `verifyConfirmation` answers 409 on a contradiction and a
 * retryable 502 when the result cannot be authenticated, which is what lets the
 * provider deliver the webhook again.
 */
export async function requireAuthenticGatewayResult(
  gateway: PaymentGateway,
  confirmation: GatewayConfirmation,
  testMode: boolean,
): Promise<void> {
  if (confirmation.test && !testMode) {
    throw new AppError(
      400,
      'GATEWAY_TEST_TRANSACTION',
      'Transacción de pruebas recibida en un entorno real.',
    );
  }

  await gateway.verifyConfirmation(confirmation);
}
