import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  BookingStatus,
  CardPaymentStatus,
  PaymentMethod,
  Prisma,
  SettlementStatus,
} from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { AppLogger } from '@/common/logging/app-logger.service';
import {
  computeCardTotals,
  type CardTotals,
} from '@/common/payments/card-totals';
import { AppConfigService } from '@/config/app-config.service';
import { PrismaService } from '@/prisma/prisma.service';
import {
  PAYMENT_GATEWAY,
  type PaymentGateway,
} from './gateway/payment-gateway.types';
import type {
  GatewayConfirmation,
  GatewayPaymentStatus,
} from './gateway/davipay.protocol';
import { requireAuthenticGatewayResult } from './gateway/gateway-confirmation.guard';
import type { CreateCardPaymentDto } from './dto/create-card-payment.dto';
import type { CreateSettlementDto } from './dto/create-settlement.dto';
import type { ListCardPaymentsQueryDto } from './dto/list-card-payments-query.dto';
import type { MarkSettlementPaidDto } from './dto/mark-settlement-paid.dto';

const STATUS_BY_GATEWAY: Record<GatewayPaymentStatus, CardPaymentStatus> = {
  approved: CardPaymentStatus.paid,
  declined: CardPaymentStatus.declined,
  pending: CardPaymentStatus.pending,
  failed: CardPaymentStatus.failed,
};

const cardPaymentSelect = {
  id: true,
  reference: true,
  status: true,
  providerStatus: true,
  currency: true,
  bookingAmountMinor: true,
  platformFeeMinor: true,
  gatewayFeeEstimatedMinor: true,
  gatewayFeeReportedMinor: true,
  totalMinor: true,
  checkoutSessionId: true,
  settlementId: true,
  approvedAt: true,
  createdAt: true,
  booking: {
    select: {
      id: true,
      publicCode: true,
      startsAt: true,
      endsAt: true,
      status: true,
      space: { select: { id: true, name: true } },
      player: {
        select: { id: true, profile: { select: { displayName: true } } },
      },
    },
  },
  settlement: {
    select: { id: true, status: true, reference: true, paidAt: true },
  },
} satisfies Prisma.BookingPaymentSelect;

type CardPaymentRow = Prisma.BookingPaymentGetPayload<{
  select: typeof cardPaymentSelect;
}>;

export interface CardPaymentEntry {
  id: string;
  reference: string;
  status: CardPaymentStatus;
  providerStatus: string | null;
  currency: string;
  bookingAmountMinor: string;
  platformFeeMinor: string;
  gatewayFeeEstimatedMinor: string;
  gatewayFeeReportedMinor: string | null;
  totalMinor: string;
  approvedAt: string | null;
  createdAt: string;
  booking: {
    id: string;
    publicCode: string;
    startsAt: string;
    endsAt: string;
    status: BookingStatus;
    spaceName: string;
    playerName: string | null;
  };
  settlement: {
    id: string;
    status: SettlementStatus;
    reference: string | null;
    paidAt: string | null;
  } | null;
}

export interface CardPaymentStartResponse {
  paymentId: string;
  reference: string;
  status: CardPaymentStatus;
  currency: string;
  bookingAmountMinor: string;
  platformFeeMinor: string;
  gatewayFeeEstimatedMinor: string;
  totalMinor: string;
  internationalCardsAllowed: boolean;
  checkout: {
    sessionId: string;
    checkoutScriptUrl: string;
    testMode: boolean;
  };
}

export interface CardPaymentsLedger {
  entries: CardPaymentEntry[];
  totals: {
    /** Approved and not yet included in any settlement. */
    pendingMinor: string;
    /** Charged for a booking that was already expired or cancelled; refund it. */
    unmatchedMinor: string;
    /** Approved and already grouped in a settlement. */
    settledMinor: string;
    /** Approved and paid out to the establishment. */
    paidOutMinor: string;
    currency: string;
  };
}

export interface SettlementSummary {
  id: string;
  status: SettlementStatus;
  reference: string | null;
  amountMinor: string;
  currency: string;
  paidAt: string | null;
  createdAt: string;
  paymentCount: number;
}

export interface ConfirmationResult {
  reference: string;
  paymentStatus: CardPaymentStatus;
  bookingStatus: BookingStatus | null;
  alreadyProcessed: boolean;
}

/**
 * Card payments and the payout ledger.
 *
 * The platform charges the customer once on its own gateway account. The venue
 * keeps the booking value, the platform registers its fee and the gateway takes
 * its commission from the total, so every attempt stores the whole split.
 *
 * Two invariants drive the code below:
 *   1. A booking is confirmed only by a verified gateway confirmation, and a
 *      booking that already expired or was cancelled is never revived. Money
 *      that arrives for a dead booking is stored as `paid_unmatched` so it can
 *      be refunded instead of vanishing.
 *   2. A repeated confirmation is acknowledged without being processed twice.
 *      `provider_transaction_id` is unique and the row is locked inside the
 *      transaction before any write.
 */
@Injectable()
export class CardPaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly logger: AppLogger,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
  ) {}

  /**
   * `POST /me/bookings/:id/card-payment`: the player pays their own booking.
   */
  async startForPlayer(
    actorId: string,
    bookingId: string,
    dto: CreateCardPaymentDto,
    now: Date | (() => Date) = () => new Date(),
  ): Promise<CardPaymentStartResponse> {
    const booking = await this.loadBooking(bookingId);

    if (booking.playerId !== actorId) {
      throw new AppError(404, 'BOOKING_NOT_FOUND', 'La reserva no existe.');
    }

    return this.startLocked(
      actorId, booking, dto, typeof now === 'function' ? now : () => now,
    );
  }

  /**
   * `POST /establishments/:id/bookings/:id/card-payment`: staff charges the
   * customer from the portal. The establishment comes from the path.
   */
  async startForTenant(
    actorId: string,
    establishmentId: string,
    bookingId: string,
    dto: CreateCardPaymentDto,
    now: Date | (() => Date) = () => new Date(),
  ): Promise<CardPaymentStartResponse> {
    const booking = await this.loadBooking(bookingId);

    if (booking.establishmentId !== establishmentId) {
      throw new AppError(404, 'BOOKING_NOT_FOUND', 'La reserva no existe.');
    }

    return this.startLocked(
      actorId, booking, dto, typeof now === 'function' ? now : () => now,
    );
  }

  /**
   * Gateway confirmation. Public endpoint: the signature is the only credential
   * and it is verified before anything else touches the database.
   *
   * `now` acepta también un reloj (`() => Date`) para que el vencimiento del
   * hold se mida con el reloj de *después* de la validación con el proveedor y
   * con la reserva ya bloqueada: esa llamada puede tardar hasta el timeout y
   * una reserva que vencía durante la espera no se confirma. Un `Date` se
   * conserva por compatibilidad, pero se envuelve: el instante se lee dentro de
   * la transacción, nunca al entrar.
   */
  async handleConfirmation(
    payload: Record<string, unknown>,
    now: Date | (() => Date) = () => new Date(),
  ): Promise<ConfirmationResult> {
    const gatewayConfig = this.requireGatewayConfig();
    const confirmation = this.gateway.parseConfirmation(payload);

    // Sandbox transaction in live mode, and the result authenticated with the
    // provider (the signature does not cover the invoice nor the outcome).
    await requireAuthenticGatewayResult(
      this.gateway,
      confirmation,
      gatewayConfig.testMode,
    );

    const clock = typeof now === 'function' ? now : () => now;

    return this.prisma.$transaction((tx) =>
      applyConfirmation(tx, confirmation, clock, this.logger),
    );
  }

  /** Ledger of card attempts plus the settlement state of the establishment. */
  async list(
    establishmentId: string,
    query: ListCardPaymentsQueryDto,
  ): Promise<CardPaymentsLedger> {
    const rows = await this.prisma.bookingPayment.findMany({
      where: {
        establishmentId,
        ...(query.status ? { status: query.status } : {}),
        ...(query.settlement === 'pending'
          ? { settlementId: null }
          : query.settlement === 'paid'
            ? { settlement: { is: { status: SettlementStatus.paid } } }
            : {}),
      },
      select: cardPaymentSelect,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 500,
    });

    const totals = await this.totals(establishmentId);
    return { entries: rows.map(toCardPaymentEntry), totals };
  }

  /**
   * Groups every approved-but-unsettled payment into a payout batch. The amount
   * is the sum of the booking values: that is what the venue receives.
   */
  async createSettlement(
    actorId: string,
    establishmentId: string,
    _dto: CreateSettlementDto,
  ): Promise<SettlementSummary> {
    return this.prisma.$transaction(async (tx) => {
      const payments = await tx.bookingPayment.findMany({
        where: {
          establishmentId,
          status: CardPaymentStatus.paid,
          settlementId: null,
        },
        select: { id: true, bookingAmountMinor: true, currency: true },
      });

      if (payments.length === 0) {
        throw new AppError(
          409,
          'NOTHING_TO_SETTLE',
          'No hay pagos con tarjeta pendientes de liquidar.',
        );
      }

      const currencies = new Set(payments.map((payment) => payment.currency));
      if (currencies.size > 1) {
        throw new AppError(
          409,
          'MIXED_CURRENCY_SETTLEMENT',
          'Los pagos pendientes no comparten la misma moneda.',
        );
      }

      const amountMinor = payments.reduce(
        (sum, payment) => sum + payment.bookingAmountMinor,
        0n,
      );

      const settlement = await tx.settlement.create({
        data: {
          establishmentId,
          status: SettlementStatus.pending,
          amountMinor,
          currency: payments[0].currency,
          createdByUserId: actorId,
        },
        select: {
          id: true,
          status: true,
          reference: true,
          amountMinor: true,
          currency: true,
          paidAt: true,
          createdAt: true,
        },
      });

      await tx.bookingPayment.updateMany({
        where: { id: { in: payments.map((payment) => payment.id) } },
        data: { settlementId: settlement.id },
      });

      this.logger.raw.info(
        {
          event: 'settlement_created',
          settlementId: settlement.id,
          establishmentId,
          amountMinor: amountMinor.toString(),
          paymentCount: payments.length,
          actorId,
        },
        'settlement_created',
      );

      return {
        ...settlement,
        amountMinor: settlement.amountMinor.toString(),
        paidAt: settlement.paidAt ? settlement.paidAt.toISOString() : null,
        createdAt: settlement.createdAt.toISOString(),
        paymentCount: payments.length,
      };
    });
  }

  /** Marks the payout as done with its date and bank reference. */
  async markSettlementPaid(
    actorId: string,
    establishmentId: string,
    settlementId: string,
    dto: MarkSettlementPaidDto,
    now: Date = new Date(),
  ): Promise<SettlementSummary> {
    return this.prisma.$transaction(async (tx) => {
      const settlement = await tx.settlement.findFirst({
        where: { id: settlementId, establishmentId },
        select: {
          id: true,
          status: true,
          reference: true,
          amountMinor: true,
          currency: true,
          paidAt: true,
          createdAt: true,
          _count: { select: { payments: true } },
        },
      });

      if (!settlement) {
        throw new AppError(
          404,
          'SETTLEMENT_NOT_FOUND',
          'La liquidación no existe.',
        );
      }

      if (settlement.status === SettlementStatus.paid) {
        const { _count, ...summary } = settlement;
        return {
          ...summary,
          amountMinor: summary.amountMinor.toString(),
          paidAt: summary.paidAt ? summary.paidAt.toISOString() : null,
          createdAt: summary.createdAt.toISOString(),
          paymentCount: _count.payments,
        };
      }

      const updated = await tx.settlement.update({
        where: { id: settlement.id },
        data: {
          status: SettlementStatus.paid,
          reference: dto.reference.trim(),
          paidAt: dto.paidAt ? new Date(dto.paidAt) : now,
        },
        select: {
          id: true,
          status: true,
          reference: true,
          amountMinor: true,
          currency: true,
          paidAt: true,
          createdAt: true,
          _count: { select: { payments: true } },
        },
      });

      this.logger.raw.info(
        {
          event: 'settlement_paid',
          settlementId: updated.id,
          establishmentId,
          reference: updated.reference,
          amountMinor: updated.amountMinor.toString(),
          actorId,
        },
        'settlement_paid',
      );

      const { _count: updatedCount, ...updatedSummary } = updated;

      return {
        ...updatedSummary,
        amountMinor: updatedSummary.amountMinor.toString(),
        paidAt: updatedSummary.paidAt ? updatedSummary.paidAt.toISOString() : null,
        createdAt: updatedSummary.createdAt.toISOString(),
        paymentCount: updatedCount.payments,
      };
    });
  }

  async listSettlements(establishmentId: string): Promise<SettlementSummary[]> {
    const rows = await this.prisma.settlement.findMany({
      where: { establishmentId },
      select: {
        id: true,
        status: true,
        reference: true,
        amountMinor: true,
        currency: true,
        paidAt: true,
        createdAt: true,
        _count: { select: { payments: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 200,
    });

    return rows.map(({ _count, ...row }) => ({
      ...row,
      amountMinor: row.amountMinor.toString(),
      paidAt: row.paidAt ? row.paidAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      paymentCount: _count.payments,
    }));
  }

  private async startLocked(
    actorId: string,
    original: LoadedBooking,
    dto: CreateCardPaymentDto,
    clock: () => Date,
  ): Promise<CardPaymentStartResponse> {
    return this.prisma.$transaction(async (tx) => {
      // Serialize checkout retries across instances and re-read after locking.
      await tx.$queryRaw`
        SELECT id FROM bookings WHERE id = ${original.id}::uuid FOR UPDATE
      `;
      const booking = await this.loadBooking(original.id, tx);
      if (
        booking.playerId !== original.playerId ||
        booking.establishmentId !== original.establishmentId
      ) {
        throw new AppError(404, 'BOOKING_NOT_FOUND', 'La reserva no existe.');
      }
      return this.start(actorId, booking, dto, clock, tx);
    }, { timeout: 30_000 });
  }

  private async start(
    actorId: string,
    booking: LoadedBooking,
    dto: CreateCardPaymentDto,
    clock: () => Date,
    tx: Prisma.TransactionClient,
  ): Promise<CardPaymentStartResponse> {
    const now = clock();
    const gatewayConfig = this.requireGatewayConfig();

    if (booking.paymentMethod !== PaymentMethod.card) {
      throw new AppError(
        409,
        'CARD_PAYMENT_NOT_APPLICABLE',
        'La reserva no se paga con tarjeta.',
      );
    }

    if (booking.status !== BookingStatus.pending_payment) {
      throw new AppError(
        409,
        'BOOKING_NOT_PENDING_PAYMENT',
        'La reserva no está pendiente de pago.',
      );
    }

    if (booking.expiresAt === null || booking.expiresAt.getTime() <= now.getTime()) {
      throw new AppError(
        409,
        'BOOKING_HOLD_EXPIRED',
        'La reserva expiró. Vuelve a seleccionar el horario.',
      );
    }

    if (
      gatewayConfig.rejectInternational &&
      dto.cardOrigin === 'international'
    ) {
      throw new AppError(
        422,
        'INTERNATIONAL_CARDS_REJECTED',
        'Por ahora solo se aceptan tarjetas nacionales.',
      );
    }

    // Reuse the live attempt: pressing "pay" twice must not create two charges.
    const existing = await tx.bookingPayment.findFirst({
      where: {
        bookingId: booking.id,
        status: CardPaymentStatus.pending,
        checkoutSessionId: { not: null },
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true, reference: true, checkoutSessionId: true },
    });

    if (existing?.checkoutSessionId) {
      if (booking.expiresAt.getTime() <= clock().getTime()) {
        throw new AppError(409, 'BOOKING_HOLD_EXPIRED', 'La reserva expiró. Vuelve a seleccionar el horario.');
      }
      return this.startResponse(booking, {
        id: existing.id,
        reference: existing.reference,
        sessionId: existing.checkoutSessionId,
      });
    }

    const totals = this.totalsFor(booking);
    const reference = `cp_${randomUUID()}`;
    const description = `Reserva ${booking.publicCode}`;

    const session = await this.gateway.createCheckoutSession({
      reference,
      amountMinor: totals.totalMinor,
      currency: booking.currency,
      description,
      responseUrl: `${this.config.env.WEB_APP_URL}/reservas/${booking.id}`,
      confirmationUrl: `${this.config.apiPublicUrl}/webhooks/davipay`,
    });

    // Do not return a checkout if the provider call outlasted the hold.
    if (booking.expiresAt === null || booking.expiresAt.getTime() <= clock().getTime()) {
      throw new AppError(409, 'BOOKING_HOLD_EXPIRED', 'La reserva expiró. Vuelve a seleccionar el horario.');
    }

    const created = await tx.bookingPayment.create({
      data: {
        bookingId: booking.id,
        establishmentId: booking.establishmentId,
        reference,
        currency: booking.currency,
        bookingAmountMinor: totals.bookingAmountMinor,
        platformFeeMinor: totals.platformFeeMinor,
        gatewayFeeEstimatedMinor: totals.gatewayFeeEstimatedMinor,
        totalMinor: totals.totalMinor,
        checkoutSessionId: session.sessionId,
      },
      select: { id: true, reference: true },
    });

    this.logger.raw.info(
      {
        event: 'card_payment_started',
        paymentId: created.id,
        reference: created.reference,
        bookingId: booking.id,
        establishmentId: booking.establishmentId,
        totalMinor: totals.totalMinor.toString(),
        actorId,
      },
      'card_payment_started',
    );

    return this.startResponse(booking, {
      id: created.id,
      reference: created.reference,
      sessionId: session.sessionId,
    });
  }

  private startResponse(
    booking: LoadedBooking,
    payment: { id: string; reference: string; sessionId: string },
  ): CardPaymentStartResponse {
    const gatewayConfig = this.requireGatewayConfig();
    const totals = this.totalsFor(booking);

    return {
      paymentId: payment.id,
      reference: payment.reference,
      status: CardPaymentStatus.pending,
      currency: booking.currency,
      bookingAmountMinor: totals.bookingAmountMinor.toString(),
      platformFeeMinor: totals.platformFeeMinor.toString(),
      gatewayFeeEstimatedMinor: totals.gatewayFeeEstimatedMinor.toString(),
      totalMinor: totals.totalMinor.toString(),
      internationalCardsAllowed: !gatewayConfig.rejectInternational,
      checkout: {
        sessionId: payment.sessionId,
        checkoutScriptUrl: gatewayConfig.checkoutScriptUrl,
        testMode: gatewayConfig.testMode,
      },
    };
  }

  private totalsFor(booking: LoadedBooking): CardTotals {
    return computeCardTotals(booking.totalMinor, this.config.cardFeeRates);
  }

  private async loadBooking(
    bookingId: string,
    database: Pick<Prisma.TransactionClient, 'booking'> = this.prisma,
  ): Promise<LoadedBooking> {
    const booking = await database.booking.findUnique({
      where: { id: bookingId },
      select: {
        id: true,
        publicCode: true,
        establishmentId: true,
        playerId: true,
        status: true,
        paymentMethod: true,
        totalMinor: true,
        currency: true,
        expiresAt: true,
      },
    });

    if (!booking) {
      throw new AppError(404, 'BOOKING_NOT_FOUND', 'La reserva no existe.');
    }

    return booking;
  }

  private async totals(establishmentId: string): Promise<CardPaymentsLedger['totals']> {
    const [pending, unmatched, settledPending, settlements, establishment] =
      await Promise.all([
        this.prisma.bookingPayment.aggregate({
          where: {
            establishmentId,
            status: CardPaymentStatus.paid,
            settlementId: null,
          },
          _sum: { bookingAmountMinor: true },
        }),
        this.prisma.bookingPayment.aggregate({
          where: { establishmentId, status: CardPaymentStatus.paid_unmatched },
          _sum: { bookingAmountMinor: true },
        }),
        this.prisma.bookingPayment.aggregate({
          where: {
            establishmentId,
            status: CardPaymentStatus.paid,
            settlement: { is: { status: SettlementStatus.pending } },
          },
          _sum: { bookingAmountMinor: true },
        }),
        this.prisma.settlement.groupBy({
          by: ['status'],
          where: { establishmentId },
          _sum: { amountMinor: true },
        }),
        this.prisma.establishment.findUnique({
          where: { id: establishmentId },
          select: { currency: true },
        }),
      ]);

    const paidOut =
      settlements.find((row) => row.status === SettlementStatus.paid)?._sum
        .amountMinor ?? 0n;

    return {
      pendingMinor: (pending._sum.bookingAmountMinor ?? 0n).toString(),
      unmatchedMinor: (unmatched._sum.bookingAmountMinor ?? 0n).toString(),
      settledMinor: (settledPending._sum.bookingAmountMinor ?? 0n).toString(),
      paidOutMinor: paidOut.toString(),
      currency: establishment?.currency ?? 'COP',
    };
  }

  private requireGatewayConfig() {
    const config = this.config.davipayConfig;
    if (!this.config.cardPaymentsEnabled || !config) {
      throw new AppError(
        503,
        'CARD_PAYMENTS_DISABLED',
        'El pago con tarjeta no está habilitado.',
      );
    }
    return config;
  }
}

/**
 * Aplica una confirmación ya autenticada sobre el cobro bloqueado.
 *
 * Vive fuera de la clase porque el presupuesto de arquitectura congela sus
 * métodos: es la misma transacción, solo pierde acceso a `this`.
 */
async function applyConfirmation(
  tx: Prisma.TransactionClient,
  confirmation: GatewayConfirmation,
  clock: () => Date,
  logger: AppLogger,
): Promise<ConfirmationResult> {
  const rows = await tx.$queryRaw<
    {
      id: string;
      booking_id: string;
      status: CardPaymentStatus;
      provider_transaction_id: string | null;
      total_minor: bigint;
      currency: string;
    }[]
  >`
    SELECT id, booking_id, status, provider_transaction_id, total_minor, currency
    FROM "booking_payments"
    WHERE "reference" = ${confirmation.reference}
    FOR UPDATE
  `;

  const payment = rows[0];
  if (!payment) {
    throw new AppError(
      404,
      'PAYMENT_NOT_FOUND',
      'La referencia no corresponde a un pago registrado.',
    );
  }

  // Same gateway transaction: already handled. Same reference with a
  // different transaction is a second charge on one invoice, which needs a
  // human, so it is rejected instead of silently overwriting.
  if (payment.provider_transaction_id !== null) {
    if (payment.provider_transaction_id === confirmation.providerTransactionId) {
      const bookingStatus = await bookingStatusOf(tx, payment.booking_id);
      return {
        reference: confirmation.reference,
        paymentStatus: payment.status,
        bookingStatus,
        alreadyProcessed: true,
      };
    }

    throw new AppError(
      409,
      'PAYMENT_REFERENCE_REUSED',
      'La referencia ya fue confirmada por otra transacción.',
    );
  }

  // El importe y la moneda autenticados tienen que estar y coincidir: el aviso
  // puede omitirlos y la pasarela los completa desde el registro del proveedor
  // antes de abrir esta transacción. Ausente no concilia.
  const amountMatches = reconciles(confirmation, payment);

  let nextStatus = STATUS_BY_GATEWAY[confirmation.status];
  let bookingStatus: BookingStatus | null = null;
  // Instante del asentamiento: se lee con la reserva ya bloqueada (`FOR UPDATE`)
  // cuando hay reserva que confirmar, y nunca antes de la validación.
  let appliedAt: Date | null = null;

  if (nextStatus === CardPaymentStatus.paid) {
    if (!amountMatches) {
      // The cash is real but it does not reconcile with the charge, so the
      // booking is not confirmed and the difference stays visible.
      nextStatus = CardPaymentStatus.paid_unmatched;
      logger.raw.warn(
        {
          event: 'card_payment_amount_mismatch',
          reference: confirmation.reference,
          expectedMinor: payment.total_minor.toString(),
          expectedCurrency: payment.currency,
          receivedMinor: confirmation.amountMinor?.toString() ?? null,
          receivedCurrency: confirmation.currency,
        },
        'card_payment_amount_mismatch',
      );
    } else {
      const outcome = await confirmBooking(tx, payment.booking_id, clock);
      bookingStatus = outcome.status;
      appliedAt = outcome.at;
      if (bookingStatus !== BookingStatus.confirmed) {
        nextStatus = CardPaymentStatus.paid_unmatched;
        logger.raw.warn(
          {
            event: 'card_payment_unmatched',
            reference: confirmation.reference,
            bookingId: payment.booking_id,
            bookingStatus,
          },
          'card_payment_unmatched',
        );
      }
    }
  }

  await tx.bookingPayment.update({
    where: { id: payment.id },
    data: {
      status: nextStatus,
      providerStatus: confirmation.rawStatus,
      providerRef: confirmation.providerRef,
      providerTransactionId: confirmation.providerTransactionId,
      approvedAt:
        nextStatus === CardPaymentStatus.paid ||
        nextStatus === CardPaymentStatus.paid_unmatched
          ? (appliedAt ?? clock())
          : null,
    },
  });

  logger.raw.info(
    {
      event: 'card_payment_confirmed',
      reference: confirmation.reference,
      paymentStatus: nextStatus,
      bookingId: payment.booking_id,
      bookingStatus,
    },
    'card_payment_confirmed',
  );

  return {
    reference: confirmation.reference,
    paymentStatus: nextStatus,
    bookingStatus,
    alreadyProcessed: false,
  };
}

/**
 * Confirms the booking only when the hold is still alive. Returns the status
 * the booking ended with; anything other than `confirmed` means the payment
 * must be flagged as `paid_unmatched`.
 *
 * El reloj se lee con la fila ya bloqueada (`FOR UPDATE`) y no al entrar: la
 * validación con el proveedor pudo tardar su timeout y el hold que vencía
 * durante la espera no se confirma. Devuelve el instante usado para que el
 * asentamiento del pago comparta el mismo reloj.
 */
async function confirmBooking(
  tx: Prisma.TransactionClient,
  bookingId: string,
  clock: () => Date,
): Promise<{ status: BookingStatus; at: Date }> {
  const rows = await tx.$queryRaw<
    { id: string; status: BookingStatus; expires_at: Date | null }[]
  >`
    SELECT id, status, expires_at
    FROM "bookings"
    WHERE id = ${bookingId}::uuid
    FOR UPDATE
  `;

  const at = clock();
  const booking = rows[0];
  if (!booking) return { status: BookingStatus.expired, at };

  const alive =
    booking.status === BookingStatus.pending_payment &&
    (booking.expires_at === null || booking.expires_at.getTime() > at.getTime());

  if (!alive) return { status: booking.status, at };

  await tx.booking.update({
    where: { id: bookingId },
    data: { status: BookingStatus.confirmed },
  });

  return { status: BookingStatus.confirmed, at };
}

/**
 * El cobro concilia solo si el monto y la moneda autenticados están presentes y
 * son los del pago. Un importe ausente no es «cualquier importe»: un aviso sin
 * `x_amount` aplicaría un cobro de 50 000 COP a una reserva de 49 000 COP.
 */
function reconciles(
  confirmation: GatewayConfirmation,
  payment: { total_minor: bigint; currency: string },
): boolean {
  return (
    confirmation.amountMinor !== null &&
    confirmation.currency !== null &&
    confirmation.amountMinor === payment.total_minor &&
    confirmation.currency.toUpperCase() === payment.currency.toUpperCase()
  );
}

async function bookingStatusOf(
  tx: Prisma.TransactionClient,
  bookingId: string,
): Promise<BookingStatus | null> {
  const booking = await tx.booking.findUnique({
    where: { id: bookingId },
    select: { status: true },
  });
  return booking?.status ?? null;
}

interface LoadedBooking {
  id: string;
  publicCode: string;
  establishmentId: string;
  playerId: string;
  status: BookingStatus;
  paymentMethod: PaymentMethod;
  totalMinor: bigint;
  currency: string;
  expiresAt: Date | null;
}

function toCardPaymentEntry(row: CardPaymentRow): CardPaymentEntry {
  return {
    id: row.id,
    reference: row.reference,
    status: row.status,
    providerStatus: row.providerStatus,
    currency: row.currency,
    bookingAmountMinor: row.bookingAmountMinor.toString(),
    platformFeeMinor: row.platformFeeMinor.toString(),
    gatewayFeeEstimatedMinor: row.gatewayFeeEstimatedMinor.toString(),
    gatewayFeeReportedMinor: row.gatewayFeeReportedMinor?.toString() ?? null,
    totalMinor: row.totalMinor.toString(),
    approvedAt: row.approvedAt ? row.approvedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    booking: {
      id: row.booking.id,
      publicCode: row.booking.publicCode,
      startsAt: row.booking.startsAt.toISOString(),
      endsAt: row.booking.endsAt.toISOString(),
      status: row.booking.status,
      spaceName: row.booking.space.name,
      playerName: row.booking.player.profile?.displayName ?? null,
    },
    settlement: row.settlement
      ? {
          id: row.settlement.id,
          status: row.settlement.status,
          reference: row.settlement.reference,
          paidAt: row.settlement.paidAt
            ? row.settlement.paidAt.toISOString()
            : null,
        }
      : null,
  };
}