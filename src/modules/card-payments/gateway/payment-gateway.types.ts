import type { GatewayConfirmation } from './davipay.protocol';

/** Injection token for the active gateway implementation. */
export const PAYMENT_GATEWAY = 'PAYMENT_GATEWAY';

export interface CreateCheckoutSessionInput {
  /** Our idempotency handle; travels to the provider as the invoice. */
  reference: string;
  /** Charged amount, gateway commission included. */
  amountMinor: bigint;
  currency: string;
  /** Human description shown inside the provider checkout. */
  description: string;
  customerEmail?: string;
  /** Where the customer returns after paying. */
  responseUrl: string;
  /** Server-to-server confirmation URL. */
  confirmationUrl: string;
}

export interface CheckoutSession {
  sessionId: string;
  /** Public JavaScript the portal must load to open the checkout. */
  checkoutScriptUrl: string;
  /** The card form is rendered by the provider, never by this API. */
  testMode: boolean;
  amountMinor: bigint;
}

export interface PaymentGateway {
  createCheckoutSession(
    input: CreateCheckoutSessionInput,
  ): Promise<CheckoutSession>;

  /**
   * Validates the provider signature and normalises the payload. Throws a 400
   * AppError when the payload cannot be trusted.
   */
  parseConfirmation(payload: Record<string, unknown>): GatewayConfirmation;
}
