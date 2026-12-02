import { Injectable, Logger } from '@nestjs/common';
import { AppError } from '@/common/errors/app-error';
import { toGatewayAmount } from '@/common/payments/card-totals';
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

interface LoginResponse {
  token?: string;
}

interface SessionResponse {
  success?: boolean;
  data?: { sessionId?: string };
}

const REQUEST_TIMEOUT_MS = 10_000;
/** The provider token lives ~20 minutes; refresh well before that. */
const TOKEN_TTL_MS = 10 * 60 * 1000;

/**
 * DaviPay (ePayco) REST client.
 *
 * Contract from docs.davipay.com: Basic auth against `/login` returns a bearer
 * token, and `/payment/session/create` returns the `sessionId` the browser
 * checkout is opened with. The checkout script renders the card form, so the
 * PAN, the expiry and the CVC never reach this API.
 */
@Injectable()
export class DavipayClient implements PaymentGateway {
  private readonly logger = new Logger(DavipayClient.name);
  private token: { value: string; expiresAt: number } | null = null;

  constructor(private readonly config: DavipayConfig) {}

  async createCheckoutSession(
    input: CreateCheckoutSessionInput,
  ): Promise<CheckoutSession> {
    const token = await this.getToken();
    const amount = toGatewayAmount(input.amountMinor, input.currency);

    const response = await this.request('/payment/session/create', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        checkout_version: '2',
        name: input.description.slice(0, 100),
        description: input.description,
        currency: input.currency,
        amount,
        invoice: input.reference,
        country: 'CO',
        lang: 'ES',
        response: input.responseUrl,
        confirmation: input.confirmationUrl,
      }),
    });

    const payload = (await response.json()) as SessionResponse;
    const sessionId = payload.data?.sessionId;
    if (!payload.success || !sessionId) {
      this.logger.error(
        { event: 'davipay_session_failed', reference: input.reference },
        'La pasarela no devolvió un sessionId',
      );
      throw new AppError(
        502,
        'GATEWAY_SESSION_FAILED',
        'La pasarela no pudo iniciar el pago.',
      );
    }

    return {
      sessionId,
      checkoutScriptUrl: this.config.checkoutScriptUrl,
      testMode: this.config.testMode,
      amountMinor: input.amountMinor,
    };
  }

  parseConfirmation(payload: Record<string, unknown>): GatewayConfirmation {
    return parseDavipayConfirmation(payload, this.config);
  }

  private async getToken(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now()) {
      return this.token.value;
    }

    const basic = Buffer.from(
      `${this.config.publicKey}:${this.config.privateKey}`,
    ).toString('base64');

    const response = await this.request('/login', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/json',
      },
    });

    const payload = (await response.json()) as LoginResponse;
    if (!payload.token) {
      throw new AppError(
        502,
        'GATEWAY_AUTH_FAILED',
        'La pasarela rechazó las credenciales.',
      );
    }

    this.token = {
      value: payload.token,
      expiresAt: Date.now() + TOKEN_TTL_MS,
    };
    return this.token.value;
  }

  private async request(
    path: string,
    init: RequestInit,
  ): Promise<Response> {
    let response: Response;
    try {
      response = await fetch(`${this.config.baseUrl}${path}`, {
        ...init,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      this.logger.error(
        { event: 'davipay_unreachable', path, error: `${error}` },
        'No se pudo contactar la pasarela',
      );
      throw new AppError(
        502,
        'GATEWAY_UNAVAILABLE',
        'La pasarela de pagos no está disponible.',
      );
    }

    if (!response.ok) {
      this.token = null;
      throw new AppError(
        502,
        'GATEWAY_UNAVAILABLE',
        'La pasarela de pagos respondió con error.',
        { status: response.status },
      );
    }

    return response;
  }
}
