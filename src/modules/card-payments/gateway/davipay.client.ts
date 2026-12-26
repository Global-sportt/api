import { Injectable, Logger } from '@nestjs/common';
import { AppError } from '@/common/errors/app-error';
import { toGatewayAmount } from '@/common/payments/card-totals';
import type { DavipayConfig } from '@/config/app-config.service';
import {
  assertDavipayRecordMatches,
  parseDavipayConfirmation,
  parseDavipayProviderRecord,
  verificationUnavailable,
  type DavipayProviderRecord,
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
/** The validation record is a handful of fields; anything bigger is junk. */
const VERIFICATION_MAX_BYTES = 64 * 1024;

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

  /**
   * Authenticates the result with the provider.
   *
   * The webhook signature does not cover `x_response` nor `x_id_invoice`, so a
   * signed transaction can be replayed onto another invoice with any claimed
   * outcome. The validation endpoint returns the provider's own record of the
   * transaction; `assertDavipayRecordMatches` refuses it unless the result, the
   * invoice, the transaction, the amount and the currency agree.
   *
   * Fails closed: without a configured (https) validation base in live mode —
   * or when the provider cannot be asked — nothing is authenticated and the
   * caller gets a retryable 502 with no mutation applied.
   */
  async verifyConfirmation(confirmation: GatewayConfirmation): Promise<void> {
    const base = this.config.validationBaseUrl;
    if (!base) {
      if (this.config.testMode) {
        // Sandbox: no real money moves and the provider record cannot be
        // assumed to exist. The signature is the contract there.
        this.logger.debug(
          { event: 'davipay_verification_skipped', reference: confirmation.reference },
          'Sin URL de validación configurada en modo de pruebas',
        );
        return;
      }
      throw verificationUnavailable('sin DAVIPAY_VALIDATION_BASE_URL configurada');
    }

    if (!confirmation.providerRef) {
      throw verificationUnavailable('la confirmación no trae x_ref_payco');
    }

    const record = await this.fetchProviderRecord(confirmation.providerRef);
    const authenticated = assertDavipayRecordMatches(confirmation, record);

    // El aviso puede omitir `x_amount` y `x_currency_code`: la firma los cubre,
    // pero un payload sin ellos se aplicaba a cualquier cobro. El importe y la
    // moneda que autentica el registro se escriben en la confirmación antes de
    // abrir la transacción, y la conciliación compara contra esos valores.
    confirmation.amountMinor = authenticated.amountMinor;
    confirmation.currency = authenticated.currency;
  }

  /**
   * Provider record for a reference. The host comes from configuration only:
   * a URL carried by the webhook is never followed, and redirects are refused
   * so a compromised reference cannot send the credentials to another host.
   */
  async lookupTransaction(providerRef: string): Promise<GatewayConfirmation | null> {
    if (!this.config.validationBaseUrl || !providerRef || providerRef === '.' || providerRef === '..') return null;
    const record = await this.fetchProviderRecord(providerRef);
    if (!record || record.providerRef !== providerRef || !record.reference ||
      !record.providerTransactionId || !record.rawStatus || !record.status ||
      record.amountMinor === null || !record.currency || record.test !== this.config.testMode) return null;
    const { reference, providerTransactionId, rawStatus, status, amountMinor, currency, test } = record;
    return { reference, providerRef, providerTransactionId, rawStatus, status, amountMinor, currency, test };
  }

  private async fetchProviderRecord(
    providerRef: string,
  ): Promise<DavipayProviderRecord | null> {
    const url = `${this.config.validationBaseUrl}/validation/v1/reference/${encodeURIComponent(providerRef)}`;

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'GET',
        redirect: 'error',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      this.logger.error(
        { event: 'davipay_verification_unreachable', error: error instanceof Error && error.name === 'TimeoutError' ? 'timeout' : 'network' },
        'No se pudo consultar la validación de la pasarela',
      );
      throw verificationUnavailable('la pasarela no respondió');
    }

    if (!response.ok) {
      this.logger.error(
        { event: 'davipay_verification_failed', status: response.status },
        'La validación de la pasarela respondió con error',
      );
      throw verificationUnavailable(`estado ${response.status}`);
    }

    const declaredLength = Number(response.headers?.get('content-length') ?? '');
    if (Number.isFinite(declaredLength) && declaredLength > VERIFICATION_MAX_BYTES) {
      throw verificationUnavailable('respuesta demasiado grande');
    }

    let body: string;
    try {
      body = await response.text();
    } catch {
      throw verificationUnavailable('respuesta ilegible');
    }
    if (body.length > VERIFICATION_MAX_BYTES) {
      throw verificationUnavailable('respuesta demasiado grande');
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      throw verificationUnavailable('respuesta no es JSON');
    }

    return parseDavipayProviderRecord(parsed);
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
        { event: 'davipay_unreachable', path, error: error instanceof Error && error.name === 'TimeoutError' ? 'timeout' : 'network' },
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
