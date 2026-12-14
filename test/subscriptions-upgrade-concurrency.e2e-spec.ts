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
/** Pasada la ventana del reclamo (60 s): la petición que lo tomó ya no está. */
const CLAIM_EXPIRED_AT = new Date(PRICED_AT.getTime() + 61_000);
/** Pasada la vigencia de la cotización (30 min): ya no puede cobrarse. */
const QUOTE_EXPIRED_AT = new Date(PRICED_AT.getTime() + 31 * 60 * 1000);

/** Llamada que ya llegó al proveedor y que la prueba resuelve a demanda. */
interface HeldCheckout {
  reference: string;
  sessionId: string;
  /** El proveedor termina abriendo la sesión. */
  open(): void;
  /** La llamada se cae después de la pausa (red, timeout, caída). */
  fail(error?: Error): void;
}

/** Pasarela simulada: cuenta sesiones, retiene llamadas y falla a demanda. */
class SimulatedGateway implements PaymentGateway {
  references: string[] = [];
  failNext = false;
  private readonly heldCalls = new Set<number>();
  private readonly calls: HeldCheckout[] = [];
  private readonly arrivals = new Set<() => void>();

  /** La `index`-ésima llamada (1-based) queda retenida hasta que la prueba la resuelva. */
  holdCall(index: number): void {
    this.heldCalls.add(index);
  }

  async createCheckoutSession(
    input: CreateCheckoutSessionInput,
  ): Promise<CheckoutSession> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('pasarela no disponible');
    }

    const index = this.references.push(input.reference);
    const session: CheckoutSession = {
      sessionId: `sess-${index}`,
      checkoutScriptUrl: 'https://checkout.test/checkout.js',
      testMode: true,
      amountMinor: input.amountMinor,
    };

    if (!this.heldCalls.has(index)) return session;

    return new Promise<CheckoutSession>((resolve, reject) => {
      this.calls.push({
        reference: input.reference,
        sessionId: session.sessionId,
        open: () => resolve(session),
        fail: (error = new Error('pasarela no disponible')) => reject(error),
      });
      for (const notify of this.arrivals) notify();
      this.arrivals.clear();
    });
  }

  /** Espera a que la `index`-ésima llamada (1-based) llegue al proveedor. */
  async waitForCall(index: number): Promise<HeldCheckout> {
    while (this.calls.length < index) {
      await new Promise<void>((resolve) => this.arrivals.add(resolve));
    }
    return this.calls[index - 1];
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
    try {
      if (created.length > 0) {
        await prisma.establishment.deleteMany({ where: { id: { in: created } } });
      }
      // El actor solo se borra si se creó en esta suite: un `actorId` sin alta
      // (o compartido) no debe arrastrar filas ajenas al limpiar.
      if (actorId) {
        await prisma.user.deleteMany({ where: { id: actorId } });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  it('el doble clic de una cotización abre una sola sesión externa', async () => {
    const { establishmentId, subscriptionId } = await createFixture();
    const quote = await lifecycle.quoteUpgrade(
      establishmentId,
      actorId,
      'premium',
      PRICED_AT,
    );

    gateway.holdCall(1);
    const first = lifecycle.confirmUpgrade(
      establishmentId,
      actorId,
      quote.id,
      true,
      PRICED_AT,
    );
    const call = await gateway.waitForCall(1);

    // La primera petición está en la pasarela: ya reclamó la cotización y su
    // cobro existe sin sesión.
    const duplicate = await lifecycle
      .confirmUpgrade(establishmentId, actorId, quote.id, true, PRICED_AT)
      .then(() => null, (error: { code?: string; status?: number }) => error);
    call.open();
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

    gateway.holdCall(1);
    const first = lifecycle.confirmUpgrade(
      establishmentId,
      actorId,
      quoteA.id,
      true,
      PRICED_AT,
    );
    const call = await gateway.waitForCall(1);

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
    call.open();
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

  it('una cotización caducada queda expirada aunque la confirmación devuelva 409', async () => {
    const { establishmentId } = await createFixture();
    const quote = await lifecycle.quoteUpgrade(
      establishmentId,
      actorId,
      'premium',
      PRICED_AT,
    );

    await expect(
      lifecycle.confirmUpgrade(establishmentId, actorId, quote.id, true, QUOTE_EXPIRED_AT),
    ).rejects.toMatchObject({ status: 409, code: 'QUOTE_EXPIRED' });

    // Sin el commit de la expiración la cotización volvía a `pending` y el
    // siguiente intento la aceptaba igual: el 409 era cosmético.
    const stored = await prisma.subscriptionQuote.findUniqueOrThrow({
      where: { id: quote.id },
      select: { status: true },
    });
    expect(stored.status).toBe(SubscriptionQuoteStatus.expired);
    expect(
      await prisma.subscriptionCharge.count({ where: { quoteId: quote.id } }),
    ).toBe(0);
    expect(gateway.references).toHaveLength(0);
  });

  it('un intento abandonado se cierra en la base y deja de bloquear el ciclo', async () => {
    const { establishmentId, subscriptionId } = await createFixture();
    const quoteA = await lifecycle.quoteUpgrade(
      establishmentId,
      actorId,
      'premium',
      PRICED_AT,
    );

    gateway.holdCall(1);
    const abandoned = lifecycle
      .confirmUpgrade(establishmentId, actorId, quoteA.id, true, PRICED_AT)
      .then(() => null, (error: { message?: string }) => error);
    const firstCall = await gateway.waitForCall(1);

    // La suscripción deja de ser promovible mientras el intento sigue sin
    // sesión: al vencer la ventana, su revalidación ya no pasa.
    await prisma.subscription.update({
      where: { id: subscriptionId },
      data: { status: SubscriptionStatus.paused },
    });

    const failed = await lifecycle
      .confirmUpgrade(establishmentId, actorId, quoteA.id, true, CLAIM_EXPIRED_AT)
      .then(() => null, (error: { code?: string; status?: number }) => error);
    expect(failed).toMatchObject({ status: 409, code: 'SUBSCRIPTION_NOT_ACTIVE' });

    // El cierre viaja en el commit: abandonado en `pending`, el ciclo quedaba
    // bloqueado para siempre.
    const stored = await prisma.subscriptionCharge.findUniqueOrThrow({
      where: { quoteId: quoteA.id },
      select: { status: true, checkoutSessionId: true },
    });
    expect(stored).toMatchObject({
      status: SubscriptionChargeStatus.failed,
      checkoutSessionId: null,
    });

    // Reactivada la suscripción, una cotización nueva del mismo ciclo ya no
    // choca con el intento muerto.
    await prisma.subscription.update({
      where: { id: subscriptionId },
      data: { status: SubscriptionStatus.active },
    });
    const quoteB = await lifecycle.quoteUpgrade(
      establishmentId,
      actorId,
      'premium',
      CLAIM_EXPIRED_AT,
    );
    const checkout = await lifecycle.confirmUpgrade(
      establishmentId,
      actorId,
      quoteB.id,
      true,
      CLAIM_EXPIRED_AT,
    );
    expect(checkout.checkout.sessionId).toBe('sess-2');

    // La respuesta tardía del primer intento no reabre nada.
    firstCall.fail(new Error('pasarela no disponible'));
    expect(await abandoned).toMatchObject({ message: 'pasarela no disponible' });
  });

  it('un intento vencido sin sesión y con la cotización caducada no bloquea la nueva', async () => {
    const { establishmentId, subscriptionId } = await createFixture();
    const quoteA = await lifecycle.quoteUpgrade(
      establishmentId,
      actorId,
      'premium',
      PRICED_AT,
    );

    gateway.holdCall(1);
    const stale = lifecycle
      .confirmUpgrade(establishmentId, actorId, quoteA.id, true, PRICED_AT)
      .then(() => null, (error: { message?: string }) => error);
    const firstCall = await gateway.waitForCall(1);

    // Vencieron la ventana del reclamo y la vigencia de la cotización A: su
    // intento ya no puede cobrarse nunca.
    const quoteB = await lifecycle.quoteUpgrade(
      establishmentId,
      actorId,
      'premium',
      QUOTE_EXPIRED_AT,
    );
    const checkout = await lifecycle.confirmUpgrade(
      establishmentId,
      actorId,
      quoteB.id,
      true,
      QUOTE_EXPIRED_AT,
    );
    expect(checkout.checkout.sessionId).toBe('sess-2');

    const charges = await prisma.subscriptionCharge.findMany({
      where: { subscriptionId },
      select: { quoteId: true, status: true, checkoutSessionId: true },
    });
    expect(
      charges.find((charge) => charge.quoteId === quoteA.id),
    ).toMatchObject({ status: SubscriptionChargeStatus.failed });
    expect(
      charges.find((charge) => charge.quoteId === quoteB.id),
    ).toMatchObject({
      status: SubscriptionChargeStatus.pending,
      checkoutSessionId: 'sess-2',
    });

    firstCall.fail(new Error('pasarela no disponible'));
    expect(await stale).toMatchObject({ message: 'pasarela no disponible' });
  });

  it('la respuesta tardía de un intento vencido no borra el reclamo que lo retomó', async () => {
    const { establishmentId } = await createFixture();
    const quote = await lifecycle.quoteUpgrade(
      establishmentId,
      actorId,
      'premium',
      PRICED_AT,
    );

    // Ambas llamadas al proveedor quedan retenidas: la primera es el intento
    // cuya ventana venció; la segunda, el que retomó la misma fila y todavía no
    // guardó sesión cuando la primera responde.
    gateway.holdCall(1);
    gateway.holdCall(2);
    const late = lifecycle
      .confirmUpgrade(establishmentId, actorId, quote.id, true, PRICED_AT)
      .then(() => null, (error: { message?: string }) => error);
    const firstCall = await gateway.waitForCall(1);

    const retaken = lifecycle.confirmUpgrade(
      establishmentId,
      actorId,
      quote.id,
      true,
      CLAIM_EXPIRED_AT,
    );
    const secondCall = await gateway.waitForCall(2);
    expect(secondCall.reference).toBe(firstCall.reference);

    // La primera llamada se cae ahora, antes de que la segunda guarde sesión:
    // su liberación no puede borrar el cobro del reclamo vigente.
    firstCall.fail(new Error('pasarela no disponible'));
    expect(await late).toMatchObject({ message: 'pasarela no disponible' });

    secondCall.open();
    const checkout = await retaken;
    expect(checkout.checkout.sessionId).toBe('sess-2');

    const charges = await prisma.subscriptionCharge.findMany({
      where: { quoteId: quote.id },
      select: { reference: true, status: true, checkoutSessionId: true },
    });
    expect(charges).toHaveLength(1);
    expect(charges[0]).toMatchObject({
      reference: firstCall.reference,
      status: SubscriptionChargeStatus.pending,
      checkoutSessionId: 'sess-2',
    });
    const stored = await prisma.subscriptionQuote.findUniqueOrThrow({
      where: { id: quote.id },
      select: { status: true },
    });
    expect(stored.status).toBe(SubscriptionQuoteStatus.confirmed);
  });

  it('la sesión de una respuesta tardía no pisa la del reclamo vigente', async () => {
    const { establishmentId } = await createFixture();
    const quote = await lifecycle.quoteUpgrade(
      establishmentId,
      actorId,
      'premium',
      PRICED_AT,
    );

    gateway.holdCall(1);
    gateway.holdCall(2);
    const late = lifecycle
      .confirmUpgrade(establishmentId, actorId, quote.id, true, PRICED_AT)
      .then(() => null, (error: { code?: string; status?: number }) => error);
    const firstCall = await gateway.waitForCall(1);

    const retaken = lifecycle.confirmUpgrade(
      establishmentId,
      actorId,
      quote.id,
      true,
      CLAIM_EXPIRED_AT,
    );
    const secondCall = await gateway.waitForCall(2);

    // La primera abre sesión antes de que la segunda la guarde: no puede
    // escribir sobre una fila que ya pertenece a otra petición.
    firstCall.open();
    expect(await late).toMatchObject({ status: 409, code: 'QUOTE_NOT_PAYABLE' });

    secondCall.open();
    const checkout = await retaken;
    expect(checkout.checkout.sessionId).toBe('sess-2');

    const stored = await prisma.subscriptionCharge.findUniqueOrThrow({
      where: { quoteId: quote.id },
      select: { checkoutSessionId: true },
    });
    expect(stored.checkoutSessionId).toBe('sess-2');
  });

  it('un error inesperado dentro de la transacción no deja el intento reclamado', async () => {
    const { establishmentId } = await createFixture();
    const quote = await lifecycle.quoteUpgrade(
      establishmentId,
      actorId,
      'premium',
      PRICED_AT,
    );

    // El actor inexistente viola la FK del evento, que se escribe al final de
    // la transacción: es un error inesperado, no una salida de dominio.
    await expect(
      lifecycle.confirmUpgrade(establishmentId, randomUUID(), quote.id, true, PRICED_AT),
    ).rejects.toThrow();

    expect(
      await prisma.subscriptionCharge.count({ where: { quoteId: quote.id } }),
    ).toBe(0);
    const stored = await prisma.subscriptionQuote.findUniqueOrThrow({
      where: { id: quote.id },
      select: { status: true },
    });
    expect(stored.status).toBe(SubscriptionQuoteStatus.pending);
    expect(gateway.references).toHaveLength(0);
  });
});
