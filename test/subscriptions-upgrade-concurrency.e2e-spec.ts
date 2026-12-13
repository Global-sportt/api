import { randomUUID } from 'node:crypto';
import {
  SubscriptionChargeStatus,
  SubscriptionQuoteStatus,
  SubscriptionStatus,
} from '@prisma/client';
import { AppConfigService } from '@/config/app-config.service';
import { PrismaService } from '@/prisma/prisma.service';
import type { GatewayConfirmation } from '@/modules/card-payments/gateway/davipay.protocol';
import type {
  CheckoutSession,
  CreateCheckoutSessionInput,
  PaymentGateway,
} from '@/modules/card-payments/gateway/payment-gateway.types';
import { SubscriptionLifecycleService } from '@/modules/subscriptions/subscriptions-lifecycle.service';

/**
 * Concurrencia del ascenso contra PostgreSQL real.
 *
 * El hallazgo #80: `confirmUpgrade` comprobaba que no hubiera otro intento vivo
 * y recién después abría el checkout, así que dos solicitudes del mismo ciclo
 * (el doble clic, o dos cotizaciones del mismo ciclo) pasaban el chequeo y cada
 * una abría su sesión externa; la última en escribir pisaba el estado de la
 * otra. Solo la base puede probar que la reclamación serializa: el lock asesor
 * es de PostgreSQL y los dobles de Prisma no lo ejecutan.
 *
 * La pasarela es simulada y se detiene dentro del `createCheckoutSession` para
 * que la carrera sea determinista: la primera petición ya reclamó (su
 * transacción hizo commit) y está en la red cuando arranca la segunda.
 */

jest.setTimeout(120_000);

const CYCLE_START = new Date('2027-01-01T00:00:00.000Z');
const CYCLE_END = new Date('2027-02-01T00:00:00.000Z');
const PRICED_AT = new Date('2027-01-20T00:00:00.000Z');
const QUOTED_MINOR = 19_354n;

/** Pasarela simulada: cuenta sesiones, se detiene a demanda y falla a demanda. */
class SimulatedGateway implements PaymentGateway {
  references: string[] = [];
  failNext = false;
  private hold: Promise<void> | null = null;
  private releaseHold: (() => void) | null = null;
  private enteredResolve: () => void = () => {};
  private readonly entered = new Promise<void>((resolve) => {
    this.enteredResolve = resolve;
  });

  /** La siguiente llamada queda detenida hasta `release()`. */
  holdNext(): void {
    this.hold = new Promise<void>((resolve) => {
      this.releaseHold = resolve;
    });
  }

  release(): void {
    this.releaseHold?.();
  }

  /** Resuelve cuando una petición ya está dentro de la llamada al proveedor. */
  async waitUntilEntered(): Promise<void> {
    await this.entered;
  }

  async createCheckoutSession(
    input: CreateCheckoutSessionInput,
  ): Promise<CheckoutSession> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('pasarela no disponible');
    }

    this.references.push(input.reference);
    this.enteredResolve();
    if (this.hold) await this.hold;

    return {
      sessionId: `sess-${this.references.length}`,
      checkoutScriptUrl: 'https://checkout.test/checkout.js',
      testMode: true,
      amountMinor: input.amountMinor,
    };
  }

  parseConfirmation(_payload: Record<string, unknown>): GatewayConfirmation {
    throw new Error('la confirmación no participa de esta suite');
  }

  async verifyConfirmation(_confirmation: GatewayConfirmation): Promise<void> {
    return undefined;
  }
}

describe('Suscripciones — un solo ascenso por ciclo contra PostgreSQL', () => {
  let prisma: PrismaService;
  let config: AppConfigService;
  let lifecycle: SubscriptionLifecycleService;
  let gateway: SimulatedGateway;
  let actorId: string;
  const created: string[] = [];

  async function createFixture(): Promise<{
    establishmentId: string;
    subscriptionId: string;
  }> {
    const establishment = await prisma.establishment.create({
      data: {
        name: `Sede ${randomUUID().slice(0, 8)}`,
        slug: `pr80claim-${randomUUID()}`,
        planId: 'free',
      },
      select: { id: true },
    });
    created.push(establishment.id);

    const subscription = await prisma.subscription.create({
      data: {
        establishmentId: establishment.id,
        planId: 'basic',
        status: SubscriptionStatus.active,
        periodicity: 'monthly',
        priceMinor: 49_900n,
        currency: 'COP',
        currentPeriodStart: CYCLE_START,
        currentPeriodEnd: CYCLE_END,
        nextChargeAt: CYCLE_END,
        autoRenew: true,
      },
      select: { id: true },
    });

    return { establishmentId: establishment.id, subscriptionId: subscription.id };
  }

  beforeAll(async () => {
    config = new AppConfigService();
    prisma = new PrismaService(config);
    await prisma.$connect();

    const actor = await prisma.user.create({
      data: { email: `pr80claim-${randomUUID()}@example.test` },
      select: { id: true },
    });
    actorId = actor.id;
  });

  beforeEach(() => {
    gateway = new SimulatedGateway();
    lifecycle = new SubscriptionLifecycleService(prisma, config, gateway);
  });

  afterAll(async () => {
    if (created.length > 0) {
      await prisma.establishment.deleteMany({ where: { id: { in: created } } });
    }
    await prisma.user.deleteMany({ where: { id: actorId } });
    await prisma.$disconnect();
  });

  it('el doble clic de una cotización abre una sola sesión externa', async () => {
    const { establishmentId, subscriptionId } = await createFixture();
    const quote = await lifecycle.quoteUpgrade(
      establishmentId,
      actorId,
      'premium',
      PRICED_AT,
    );

    gateway.holdNext();
    const first = lifecycle.confirmUpgrade(
      establishmentId,
      actorId,
      quote.id,
      true,
      PRICED_AT,
    );
    await gateway.waitUntilEntered();

    // La primera petición está en la pasarela: ya reclamó la cotización y su
    // cobro existe sin sesión.
    const duplicate = await lifecycle
      .confirmUpgrade(establishmentId, actorId, quote.id, true, PRICED_AT)
      .then(() => null, (error: { code?: string; status?: number }) => error);
    gateway.release();
    const checkout = await first;

    expect(duplicate).toMatchObject({ status: 409, code: 'UPGRADE_CHECKOUT_PENDING' });
    expect(gateway.references).toHaveLength(1);

    const charges = await prisma.subscriptionCharge.findMany({
      where: { quoteId: quote.id },
      select: { id: true, reference: true, checkoutSessionId: true, amountMinor: true },
    });
    expect(charges).toHaveLength(1);
    expect(charges[0].reference).toBe(checkout.reference);
    expect(charges[0].amountMinor).toBe(QUOTED_MINOR);
    expect(charges[0].checkoutSessionId).toBe(checkout.checkout.sessionId);

    const events = await prisma.subscriptionEvent.count({
      where: { subscriptionId, type: 'upgrade_confirmed' },
    });
    expect(events).toBe(1);
  });

  it('dos cotizaciones del mismo ciclo no dejan dos cobros ni pisan la confirmada', async () => {
    const { establishmentId, subscriptionId } = await createFixture();
    const quoteA = await lifecycle.quoteUpgrade(
      establishmentId,
      actorId,
      'premium',
      PRICED_AT,
    );

    gateway.holdNext();
    const first = lifecycle.confirmUpgrade(
      establishmentId,
      actorId,
      quoteA.id,
      true,
      PRICED_AT,
    );
    await gateway.waitUntilEntered();

    // A está en vuelo: B se cotiza (expira las pendientes) y se intenta
    // confirmar. El chequeo de intento vivo ahora ocurre dentro del lock y ve
    // el cobro de A.
    const quoteB = await lifecycle.quoteUpgrade(
      establishmentId,
      actorId,
      'premium',
      PRICED_AT,
    );
    const secondError = await lifecycle
      .confirmUpgrade(establishmentId, actorId, quoteB.id, true, PRICED_AT)
      .then(() => null, (error: { code?: string; status?: number }) => error);
    gateway.release();
    await first;

    expect(secondError).toMatchObject({
      status: 409,
      code: 'UPGRADE_ALREADY_IN_PROGRESS',
    });
    expect(gateway.references).toHaveLength(1);

    // A no se sobrescribe: sigue confirmada y es la única con cobro vivo.
    const storedA = await prisma.subscriptionQuote.findUniqueOrThrow({
      where: { id: quoteA.id },
      select: { status: true },
    });
    expect(storedA.status).toBe(SubscriptionQuoteStatus.confirmed);

    const live = await prisma.subscriptionCharge.findMany({
      where: { subscriptionId, status: SubscriptionChargeStatus.pending },
      select: { quoteId: true },
    });
    expect(live).toHaveLength(1);
    expect(live[0].quoteId).toBe(quoteA.id);

    // B queda intacta: podrá confirmarse cuando A se resuelva.
    const storedB = await prisma.subscriptionQuote.findUniqueOrThrow({
      where: { id: quoteB.id },
      select: { status: true },
    });
    expect(storedB.status).toBe(SubscriptionQuoteStatus.pending);
  });

  it('el fallo del proveedor libera el reclamo y el reintento abre una sola sesión', async () => {
    const { establishmentId } = await createFixture();
    const quote = await lifecycle.quoteUpgrade(
      establishmentId,
      actorId,
      'premium',
      PRICED_AT,
    );

    gateway.failNext = true;
    await expect(
      lifecycle.confirmUpgrade(establishmentId, actorId, quote.id, true, PRICED_AT),
    ).rejects.toThrow('pasarela no disponible');

    // Nada quedó reclamado: ni cobro ni cotización gastada.
    expect(
      await prisma.subscriptionCharge.count({ where: { quoteId: quote.id } }),
    ).toBe(0);
    const afterFailure = await prisma.subscriptionQuote.findUniqueOrThrow({
      where: { id: quote.id },
      select: { status: true },
    });
    expect(afterFailure.status).toBe(SubscriptionQuoteStatus.pending);

    const checkout = await lifecycle.confirmUpgrade(
      establishmentId,
      actorId,
      quote.id,
      true,
      PRICED_AT,
    );

    expect(checkout.checkout.sessionId).toBe('sess-1');
    const charges = await prisma.subscriptionCharge.findMany({
      where: { quoteId: quote.id },
      select: { checkoutSessionId: true, status: true },
    });
    expect(charges).toHaveLength(1);
    expect(charges[0]).toMatchObject({
      checkoutSessionId: 'sess-1',
      status: SubscriptionChargeStatus.pending,
    });
  });

  it('repetir la confirmación devuelve la misma sesión sin volver a cobrar', async () => {
    const { establishmentId } = await createFixture();
    const quote = await lifecycle.quoteUpgrade(
      establishmentId,
      actorId,
      'premium',
      PRICED_AT,
    );

    const first = await lifecycle.confirmUpgrade(
      establishmentId,
      actorId,
      quote.id,
      true,
      PRICED_AT,
    );
    const replay = await lifecycle.confirmUpgrade(
      establishmentId,
      actorId,
      quote.id,
      true,
      new Date(PRICED_AT.getTime() + 60_000),
    );

    expect(replay.checkout.sessionId).toBe(first.checkout.sessionId);
    expect(gateway.references).toHaveLength(1);
    expect(
      await prisma.subscriptionCharge.count({ where: { quoteId: quote.id } }),
    ).toBe(1);
  });
});
