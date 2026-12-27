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

  /**
   * Authenticates the *result* with the provider, which the signature does not
   * cover: `x_response` and `x_id_invoice` are not signed, so a real signed
   * transaction can be replayed onto another invoice with any claimed outcome.
   *
   * Must resolve only when the provider's own record of the transaction agrees
   * on result, invoice, transaction, amount and currency. Implementations throw
   * a 409 `GATEWAY_VERIFICATION_MISMATCH` when the record contradicts the
   * confirmation, and a retryable 502 `GATEWAY_VERIFICATION_UNAVAILABLE` when
   * the result cannot be authenticated (no configuration, unreachable, or an
   * unusable record). Callers invoke it before applying anything: a throw must
   * leave every row untouched so the webhook can be retried.
   *
   * El importe y la moneda autenticados se devuelven en la misma
   * `confirmation` (la pasarela los escribe en ella): el aviso puede omitirlos
   * y el consumidor concilia con los del registro del proveedor.
   */
  lookupTransaction?(providerRef: string): Promise<GatewayConfirmation | null>;
  verifyConfirmation(confirmation: GatewayConfirmation): Promise<void>;
}
