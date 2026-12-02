import { Injectable } from '@nestjs/common';
import type { DavipayConfig } from '@/config/app-config.service';
import {
  parseDavipayConfirmation,
  type GatewayConfirmation,
} from './davipay.protocol';
import type {
  CheckoutSession,
  CreateCheckoutSessionInput,
  PaymentGateway,
} from './payment-gateway.types';

/**
 * Deterministic gateway used by the test suite and by environments without
 * provider credentials.
 *
 * It does not fake the protocol: signatures and payloads are parsed by the same
 * `davipay.protocol` functions as production, so an e2e run still proves the
 * signature check, the status mapping and the idempotency. Only the outbound
 * HTTP call to create the session is skipped.
 */
@Injectable()
export class MockDavipayGateway implements PaymentGateway {
  constructor(private readonly config: DavipayConfig) {}

  async createCheckoutSession(
    input: CreateCheckoutSessionInput,
  ): Promise<CheckoutSession> {
    return {
      sessionId: `mock-${input.reference}`,
      checkoutScriptUrl: this.config.checkoutScriptUrl,
      testMode: true,
      amountMinor: input.amountMinor,
    };
  }

  parseConfirmation(payload: Record<string, unknown>): GatewayConfirmation {
    return parseDavipayConfirmation(payload, this.config);
  }
}
