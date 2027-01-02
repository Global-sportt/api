import { AppConfigService } from '@/config/app-config.service';
import {
  BookingStatus,
  EstablishmentStatus,
  PaymentMethod,
  SpaceStatus,
  UserStatus,
} from '@prisma/client';

// `@cerbos/orm-prisma` imports the ESM-only `@cerbos/core`; unit tests only
// need the `PlanKind` constants at runtime (same shim as test/setup-env.ts).
jest.mock('@cerbos/core', () => ({
  PlanKind: {
    ALWAYS_ALLOWED: 'KIND_ALWAYS_ALLOWED',
    ALWAYS_DENIED: 'KIND_ALWAYS_DENIED',
    CONDITIONAL: 'KIND_CONDITIONAL',
  },
}));

import type { AppLogger } from '@/common/logging/app-logger.service';
import {
  PLAN_KIND,
  type AuthorizationService,
  type AuthorizedPrincipal,
  type PermissionResolver,
} from '@/common/authz/authorization.types';
import { AppError } from '@/common/errors/app-error';
import { wallClockToUtc } from '@/common/time/zoned-time';
import type { PrismaService } from '@/prisma/prisma.service';
import type { SlotsService } from '@/modules/spaces/slots.service';
import type {
  DiscountCodesService,
} from '@/modules/discounts/discount-codes.service';
import type {
  BookingNotificationsService,
} from '@/modules/bookings/booking-notifications.service';
import type {
  BookingNoticesService,
} from '@/modules/bookings/booking-notices.service';
import type {
  BookingRemindersService,
} from '@/modules/bookings/booking-reminders.service';
import {
  computeBookingRequestHash,
} from '@/modules/bookings/booking-idempotency';
import {
  BookingInsertService,
} from '@/modules/bookings/booking-insert.service';
import {
  BOOKING_START_TOLERANCE_MS,
  BookingsService,
  assertStartsAtNotInPast,
} from '@/modules/bookings/bookings.service';
import { BOOKING_ID, COURT_NAME, CURRENCY, CUSTOMER_EMAIL, ESTABLISHMENT_ID, OTHER_ESTABLISHMENT_ID, OTHER_USER_ID, OWNER_ID, PLAYER_PHONE_NATIONAL, SHORT_VENUE_NAME, SPACE_ID, TEST_PLAYER_EMAIL, TIMEZONE, USER_ID } from './mocks/booking-fixtures';



const playerPrincipal: AuthorizedPrincipal = {
  userId: USER_ID,
  permissions: {
    'booking:read': 'own',
    'booking:create': 'own',
    'booking:cancel': 'own',
  },
  isPlatformAdmin: false,
};

const platformPrincipal: AuthorizedPrincipal = {
  userId: USER_ID,
  permissions: {
    'booking:read': 'platform',
    'booking:create': 'platform',
    'booking:cancel': 'platform',
  },
  isPlatformAdmin: true,
};

interface PrismaMock {
  establishment: { findUnique: jest.Mock };
  space: { findUnique: jest.Mock; findFirst: jest.Mock };
  user: { findUnique: jest.Mock };
  booking: {
    findUnique: jest.Mock;
    findFirst: jest.Mock;
    findMany: jest.Mock;
    updateMany: jest.Mock;
    update: jest.Mock;
    findUniqueOrThrow: jest.Mock;
  };
  scheduleException: { findFirst: jest.Mock };
  dayClose: { findUnique: jest.Mock };
  $transaction: jest.Mock;
  $queryRaw: jest.Mock;
}

interface ServiceMocks {
  service: BookingsService;
  /** Colaborador del alta; sus métodos privados se ejercitan directamente. */
  inserts: BookingInsertService;
  prisma: PrismaMock;
  slots: { generate: jest.Mock };
  permissions: { resolve: jest.Mock };
  authorization: { can: jest.Mock; plan: jest.Mock };
  notifications: {
    notifyCreated: jest.Mock;
    notifyCancelled: jest.Mock;
    deliverPaymentLinkEmail: jest.Mock;
    notifyPaymentReminder: jest.Mock;
  };
  notices: {
    createForBooking: jest.Mock;
    createForStatusChange: jest.Mock;
  };
  reminders: { scheduleForBooking: jest.Mock };
  logger: { raw: { info: jest.Mock }; error: jest.Mock };
  discountCodes: {
    resolveForBooking: jest.Mock;
    claimForBooking: jest.Mock;
  };
}

function buildService(): ServiceMocks {
  const prisma: PrismaMock = {
    establishment: { findUnique: jest.fn() },
    space: { findUnique: jest.fn(), findFirst: jest.fn() },
    user: { findUnique: jest.fn() },
    booking: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      updateMany: jest.fn(),
      update: jest.fn(),
      findUniqueOrThrow: jest.fn(),
    },
    scheduleException: { findFirst: jest.fn() },
    dayClose: { findUnique: jest.fn() },
    $transaction: jest.fn(),
    $queryRaw: jest.fn(),
  };
  const slots = { generate: jest.fn() };
  const permissions = { resolve: jest.fn() };
  const authorization = { can: jest.fn(), plan: jest.fn() };
  const logger = { raw: { info: jest.fn() }, error: jest.fn() };
  const notifications = {
    notifyCreated: jest.fn().mockResolvedValue(undefined),
    notifyCancelled: jest.fn().mockResolvedValue(undefined),
    deliverPaymentLinkEmail: jest.fn().mockResolvedValue(undefined),
    notifyPaymentReminder: jest.fn().mockResolvedValue(undefined),
  };
  const notices = {
    createForBooking: jest.fn().mockResolvedValue(undefined),
    createForStatusChange: jest.fn().mockResolvedValue(undefined),
  };
  const discountCodes = {
    resolveForBooking: jest.fn(),
    claimForBooking: jest.fn().mockResolvedValue(undefined),
  };
  const reminders = {
    scheduleForBooking: jest.fn().mockResolvedValue({ scheduled: 0, kinds: [] }),
  };
  const config = { cardHoldTtlMs: 20 * 60 * 1000 } as unknown as AppConfigService;
  const inserts = new BookingInsertService(
    prisma as unknown as PrismaService,
    config,
    discountCodes as unknown as DiscountCodesService,
    logger as unknown as AppLogger,
  );

  const service = new BookingsService(
    prisma as unknown as PrismaService,
    slots as unknown as SlotsService,
    permissions as unknown as PermissionResolver,
    authorization as unknown as AuthorizationService,
    logger as unknown as AppLogger,
    notifications as unknown as BookingNotificationsService,
    notices as unknown as BookingNoticesService,
    reminders as unknown as BookingRemindersService,
    config,
    inserts,
  );

  return {
    service,
    inserts,
    prisma,
    slots,
    permissions,
    authorization,
    notifications,
    notices,
    reminders,
    logger,
    discountCodes,
  };
}

async function expectAppError(
  promise: Promise<unknown>,
  status: number,
  code: string,
): Promise<AppError> {
  try {
    await promise;
    throw new Error(`Se esperaba un AppError ${status} ${code}`);
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.getStatus()).toBe(status);
    expect(appError.code).toBe(code);
    return appError;
  }
}

function bookableSpace(
  establishmentStatus: EstablishmentStatus,
): Record<string, unknown> {
  return {
    id: SPACE_ID,
    establishmentId: ESTABLISHMENT_ID,
    slotMinutes: 60,
    bufferMinutes: 0,
    status: SpaceStatus.active,
    establishment: {
      timezone: TIMEZONE,
      currency: CURRENCY,
      status: establishmentStatus,
    },
    operatingHours: [],
    priceRules: [],
  };
}

function bookingRow(overrides: Record<string, unknown> = {}) {
  const startsAt = new Date(Date.now() + 60 * 60_000);
  const endsAt = new Date(startsAt.getTime() + 60 * 60_000);

  return {
    id: BOOKING_ID,
    publicCode: 'BK0123456789ABCDEF0123',
    establishmentId: ESTABLISHMENT_ID,
    spaceId: SPACE_ID,
    playerId: USER_ID,
    createdByUserId: USER_ID,
    startsAt,
    endsAt,
    status: BookingStatus.confirmed,
    paymentMethod: PaymentMethod.cash,
    totalMinor: 25_000n,
    discountCode: null,
    discountPercent: null,
    discountMinor: 0n,
    currency: CURRENCY,
    idempotencyKey: null,
    requestHash: null,
    expiresAt: null,
    createdAt: new Date('2026-11-01T12:00:00.000Z'),
    updatedAt: new Date('2026-11-01T12:00:00.000Z'),
    ...overrides,
  };
}

function futureRequest() {
  const startsAt = new Date(Date.now() + 60 * 60_000);
  return {
    spaceId: SPACE_ID,
    paymentMethod: PaymentMethod.cash,
    startsAt: startsAt.toISOString(),
    endsAt: new Date(startsAt.getTime() + 60 * 60_000).toISOString(),
  };
}

describe('BookingsService — F-01/F-02/F-06 hardening', () => {
  describe('F-01: start in the past', () => {
    it('allows the 30-second clock tolerance but rejects anything older', () => {
      const now = new Date('2026-11-26T12:00:00.000Z');

      expect(() =>
        assertStartsAtNotInPast(
          new Date(now.getTime() - BOOKING_START_TOLERANCE_MS + 1_000),
          now,
        ),
      ).not.toThrow();

      let error: AppError | undefined;
      try {
        assertStartsAtNotInPast(
          new Date(now.getTime() - BOOKING_START_TOLERANCE_MS),
          now,
        );
      } catch (caught) {
        error = caught as AppError;
      }

      expect(error).toBeInstanceOf(AppError);
      expect(error?.getStatus()).toBe(400);
      expect(error?.code).toBe('VALIDATION_ERROR');
      expect(error?.details).toEqual([
        { field: 'startsAt', constraints: ['isFuture'] },
      ]);
    });

    it('rejects a past own booking before touching the slot generator', async () => {
      const { service, prisma, slots } = buildService();
      prisma.space.findUnique.mockResolvedValue({
        id: SPACE_ID,
        establishmentId: ESTABLISHMENT_ID,
      });

      const startsAt = new Date(Date.now() - 5 * 60_000);
      const error = await expectAppError(
        service.createForPlayer(USER_ID, {
          spaceId: SPACE_ID,
          paymentMethod: PaymentMethod.cash,
          startsAt: startsAt.toISOString(),
          endsAt: new Date(startsAt.getTime() + 60 * 60_000).toISOString(),
        }),
        400,
        'VALIDATION_ERROR',
      );

      expect(error.details).toEqual([
        { field: 'startsAt', constraints: ['isFuture'] },
      ]);
      expect(slots.generate).not.toHaveBeenCalled();
    });

    it('rejects a past tenant booking before validating the player', async () => {
      const { service, prisma, slots } = buildService();
      prisma.space.findFirst.mockResolvedValue({
        id: SPACE_ID,
        establishmentId: ESTABLISHMENT_ID,
      });

      const startsAt = new Date(Date.now() - 5 * 60_000);
      const error = await expectAppError(
        service.createForTenant(USER_ID, ESTABLISHMENT_ID, {
          spaceId: SPACE_ID,
          playerId: OTHER_USER_ID,
          paymentMethod: PaymentMethod.cash,
          startsAt: startsAt.toISOString(),
          endsAt: new Date(startsAt.getTime() + 60 * 60_000).toISOString(),
        }),
        400,
        'VALIDATION_ERROR',
      );

      expect(error.details).toEqual([
        { field: 'startsAt', constraints: ['isFuture'] },
      ]);
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
      expect(slots.generate).not.toHaveBeenCalled();
    });
  });

  describe('F-02: establishment must be active', () => {
    it('rejects an own booking in a suspended establishment with a 404', async () => {
      const { service, prisma, slots } = buildService();
      prisma.space.findUnique.mockResolvedValue({
        id: SPACE_ID,
        establishmentId: ESTABLISHMENT_ID,
      });
      prisma.space.findFirst.mockResolvedValue(
        bookableSpace(EstablishmentStatus.suspended),
      );

      await expectAppError(
        service.createForPlayer(USER_ID, futureRequest()),
        404,
        'ESTABLISHMENT_NOT_FOUND',
      );
      expect(slots.generate).not.toHaveBeenCalled();
    });

    it('rejects a tenant booking in a pending establishment with a 404', async () => {
      const { service, prisma, slots } = buildService();
      prisma.space.findFirst
        .mockResolvedValueOnce({
          id: SPACE_ID,
          establishmentId: ESTABLISHMENT_ID,
        })
        .mockResolvedValueOnce(bookableSpace(EstablishmentStatus.pending));
      prisma.user.findUnique.mockResolvedValue({ status: UserStatus.active });

      await expectAppError(
        service.createForTenant(USER_ID, ESTABLISHMENT_ID, {
          ...futureRequest(),
          playerId: OTHER_USER_ID,
        }),
        404,
        'ESTABLISHMENT_NOT_FOUND',
      );
      expect(slots.generate).not.toHaveBeenCalled();
    });
  });

  describe('F-06: real resource authorization on /me detail/cancel', () => {
    it('sends the real booking attributes to Cerbos and returns 404 on deny', async () => {
      const { service, prisma, permissions, authorization } = buildService();
      const row = bookingRow({
        playerId: OTHER_USER_ID,
        createdByUserId: OTHER_USER_ID,
      });
      prisma.booking.findUnique.mockResolvedValue(row);
      permissions.resolve.mockResolvedValue(playerPrincipal);
      authorization.can.mockResolvedValue(false);

      await expectAppError(
        service.getMine(USER_ID, BOOKING_ID),
        404,
        'BOOKING_NOT_FOUND',
      );

      expect(permissions.resolve).toHaveBeenCalledWith(USER_ID);
      expect(authorization.can).toHaveBeenCalledWith(
        playerPrincipal,
        'booking',
        'read',
        {
          id: BOOKING_ID,
          playerId: OTHER_USER_ID,
          establishmentId: ESTABLISHMENT_ID,
          status: BookingStatus.confirmed,
          startsAt: row.startsAt.toISOString(),
          endsAt: row.endsAt.toISOString(),
        },
      );
    });

    it('denies cancellation of a foreign booking before the state checks', async () => {
      const { service, prisma, permissions, authorization } = buildService();
      const row = bookingRow({
        playerId: OTHER_USER_ID,
        status: BookingStatus.cancelled,
        startsAt: new Date(Date.now() - 60 * 60_000),
        endsAt: new Date(Date.now() - 30 * 60_000),
      });
      prisma.booking.findUnique.mockResolvedValue(row);
      permissions.resolve.mockResolvedValue(playerPrincipal);
      authorization.can.mockResolvedValue(false);

      await expectAppError(
        service.cancelMine(USER_ID, BOOKING_ID),
        404,
        'BOOKING_NOT_FOUND',
      );

      expect(authorization.can).toHaveBeenCalledWith(
        playerPrincipal,
        'booking',
        'cancel',
        expect.objectContaining({
          id: BOOKING_ID,
          playerId: OTHER_USER_ID,
          status: BookingStatus.cancelled,
        }),
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.booking.updateMany).not.toHaveBeenCalled();
    });

    it('keeps platform-admin scoped to its own bookings even when Cerbos allows', async () => {
      const { service, prisma, permissions, authorization } = buildService();
      prisma.booking.findUnique.mockResolvedValue(
        bookingRow({ playerId: OTHER_USER_ID }),
      );
      permissions.resolve.mockResolvedValue(platformPrincipal);
      authorization.can.mockResolvedValue(true);

      await expectAppError(
        service.getMine(USER_ID, BOOKING_ID),
        404,
        'BOOKING_NOT_FOUND',
      );
      expect(authorization.can).toHaveBeenCalled();
    });

    it('allows an owned booking when Cerbos allows', async () => {
      const { service, prisma, permissions, authorization } = buildService();
      const row = bookingRow();
      prisma.booking.findUnique.mockResolvedValue(row);
      permissions.resolve.mockResolvedValue(playerPrincipal);
      authorization.can.mockResolvedValue(true);

      await expect(service.getMine(USER_ID, BOOKING_ID)).resolves.toEqual(
        expect.objectContaining({
          id: BOOKING_ID,
          playerId: USER_ID,
          status: BookingStatus.confirmed,
          paymentMethod: PaymentMethod.cash,
        }),
      );
    });

    it('does not call Cerbos for a missing booking', async () => {
      const { service, prisma, permissions, authorization } = buildService();
      prisma.booking.findUnique.mockResolvedValue(null);

      await expectAppError(
        service.getMine(USER_ID, BOOKING_ID),
        404,
        'BOOKING_NOT_FOUND',
      );
      expect(permissions.resolve).not.toHaveBeenCalled();
      expect(authorization.can).not.toHaveBeenCalled();
    });
  });

  describe('getTransferInstructions (llave congelada por reserva)', () => {
    function transferRow(overrides: Record<string, unknown> = {}) {
      return {
        id: BOOKING_ID,
        publicCode: 'BK0123456789ABCDEF0123',
        establishmentId: ESTABLISHMENT_ID,
        playerId: USER_ID,
        startsAt: new Date(Date.now() + 3_600_000),
        endsAt: new Date(Date.now() + 7_200_000),
        status: BookingStatus.pending_payment,
        paymentMethod: PaymentMethod.transfer,
        totalMinor: 25_000n,
        currency: CURRENCY,
        expiresAt: new Date(Date.now() + 900_000),
        transferKeySnapshot: 'llave-congelada',
        ...overrides,
      };
    }

    it('devuelve la llave de la reserva con el total como string', async () => {
      const { service, prisma, permissions, authorization } = buildService();
      const row = transferRow();
      prisma.booking.findUnique.mockResolvedValue(row);
      permissions.resolve.mockResolvedValue(playerPrincipal);
      authorization.can.mockResolvedValue(true);

      await expect(
        service.getTransferInstructions(USER_ID, BOOKING_ID),
      ).resolves.toEqual({
        bookingId: BOOKING_ID,
        publicCode: 'BK0123456789ABCDEF0123',
        paymentMethod: PaymentMethod.transfer,
        status: BookingStatus.pending_payment,
        totalMinor: '25000',
        currency: CURRENCY,
        expiresAt: row.expiresAt.toISOString(),
        transferKey: 'llave-congelada',
      });
      expect(authorization.can).toHaveBeenCalledWith(
        playerPrincipal,
        'booking',
        'read',
        expect.objectContaining({ id: BOOKING_ID, playerId: USER_ID }),
      );
    });

    it('entrega la llave de una transferencia confirmada sin cambiar el estado', async () => {
      const { service, prisma, permissions, authorization } = buildService();
      const row = transferRow({ status: BookingStatus.confirmed, expiresAt: null });
      prisma.booking.findUnique.mockResolvedValue(row);
      permissions.resolve.mockResolvedValue(playerPrincipal);
      authorization.can.mockResolvedValue(true);
      await expect(service.getTransferInstructions(USER_ID, BOOKING_ID)).resolves.toMatchObject({
        status: BookingStatus.confirmed,
        expiresAt: null,
        transferKey: row.transferKeySnapshot,
      });
      expect(prisma.booking.update).not.toHaveBeenCalled();
      expect(prisma.booking.updateMany).not.toHaveBeenCalled();
    });

    it('responde 404 cuando la reserva no existe', async () => {
      const { service, prisma, permissions } = buildService();
      prisma.booking.findUnique.mockResolvedValue(null);

      await expectAppError(
        service.getTransferInstructions(USER_ID, BOOKING_ID),
        404,
        'BOOKING_NOT_FOUND',
      );
      expect(permissions.resolve).not.toHaveBeenCalled();
    });

    it('oculta la reserva de otro jugador con 404', async () => {
      const { service, prisma, permissions, authorization } = buildService();
      prisma.booking.findUnique.mockResolvedValue(
        transferRow({ playerId: OTHER_USER_ID }),
      );
      permissions.resolve.mockResolvedValue(playerPrincipal);
      authorization.can.mockResolvedValue(true);

      await expectAppError(
        service.getTransferInstructions(USER_ID, BOOKING_ID),
        404,
        'BOOKING_NOT_FOUND',
      );
    });

    it('rechaza una reserva que no se paga por transferencia', async () => {
      const { service, prisma, permissions, authorization } = buildService();
      prisma.booking.findUnique.mockResolvedValue(
        transferRow({ paymentMethod: PaymentMethod.cash }),
      );
      permissions.resolve.mockResolvedValue(playerPrincipal);
      authorization.can.mockResolvedValue(true);

      await expectAppError(
        service.getTransferInstructions(USER_ID, BOOKING_ID),
        409,
        'PAYMENT_METHOD_NOT_TRANSFER',
      );
    });

    it.each([BookingStatus.cancelled, BookingStatus.expired, BookingStatus.completed, BookingStatus.no_show, BookingStatus.checked_in])('rechaza instrucciones para el estado %s', async (status) => {
      const { service, prisma, permissions, authorization } = buildService();
      prisma.booking.findUnique.mockResolvedValue(
        transferRow({ status }),
      );
      permissions.resolve.mockResolvedValue(playerPrincipal);
      authorization.can.mockResolvedValue(true);

      await expectAppError(
        service.getTransferInstructions(USER_ID, BOOKING_ID),
        409,
        'BOOKING_NOT_PENDING_PAYMENT',
      );
    });

    it('rechaza un hold vencido', async () => {
      const { service, prisma, permissions, authorization } = buildService();
      prisma.booking.findUnique.mockResolvedValue(
        transferRow({ expiresAt: new Date(Date.now() - 1_000) }),
      );
      permissions.resolve.mockResolvedValue(playerPrincipal);
      authorization.can.mockResolvedValue(true);

      await expectAppError(
        service.getTransferInstructions(USER_ID, BOOKING_ID),
        409,
        'BOOKING_EXPIRED',
      );
    });

    it('rechaza una reserva sin llave congelada', async () => {
      const { service, prisma, permissions, authorization } = buildService();
      prisma.booking.findUnique.mockResolvedValue(
        transferRow({ transferKeySnapshot: null }),
      );
      permissions.resolve.mockResolvedValue(playerPrincipal);
      authorization.can.mockResolvedValue(true);

      await expectAppError(
        service.getTransferInstructions(USER_ID, BOOKING_ID),
        409,
        'TRANSFER_KEY_NOT_AVAILABLE',
      );
    });
  });
});

describe('CU-17tj301jmm6 — valid own booking creation', () => {
  const IDEMPOTENCY_KEY = 'booking-create-0001';

  function slotFor(startsAt: Date) {
    return {
      startsAt: startsAt.toISOString(),
      endsAt: new Date(startsAt.getTime() + 60 * 60_000).toISOString(),
      priceMinor: '25000',
      currency: CURRENCY,
      available: true as const,
    };
  }

  type Slot = ReturnType<typeof slotFor>;

  function requestFor(slot: Slot, paymentMethod: PaymentMethod) {
    return {
      spaceId: SPACE_ID,
      paymentMethod,
      startsAt: slot.startsAt,
      endsAt: slot.endsAt,
    };
  }

  /** Active space/establishment, no schedule exception and no day close. */
  function openAgenda(prisma: PrismaMock): void {
    prisma.space.findUnique.mockResolvedValue({
      id: SPACE_ID,
      establishmentId: ESTABLISHMENT_ID,
    });
    prisma.space.findFirst.mockResolvedValue(
      bookableSpace(EstablishmentStatus.active),
    );
    prisma.scheduleException.findFirst.mockResolvedValue(null);
    prisma.dayClose.findUnique.mockResolvedValue(null);
  }

  /**
   * The insert goes through `prisma.$transaction(async (tx) => ...)`: this
   * double runs the callback with a fake client so the raw INSERT stays
   * observable without a database.
   */
  function installInsertTransaction(
    prisma: PrismaMock,
    row: Record<string, unknown>,
  ): {
    $executeRaw: jest.Mock;
    $queryRaw: jest.Mock;
    booking: { updateManyAndReturn: jest.Mock; findUniqueOrThrow: jest.Mock };
  } {
    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      // `lockTransferKeyForBooking` reads the key with FOR SHARE when the
      // booking is paid by transfer; cash/card never reach this query.
      $queryRaw: jest
        .fn()
        .mockResolvedValue([{ transfer_key: 'llave-transferencia-unitaria' }]),
      booking: {
        updateManyAndReturn: jest.fn().mockResolvedValue([]),
        findUniqueOrThrow: jest.fn().mockResolvedValue(row),
      },
    };
    prisma.$transaction.mockImplementation(
      async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
    );
    return tx;
  }

  it.each([PaymentMethod.cash, PaymentMethod.transfer, PaymentMethod.card])(
    'creates an own booking paid with %s and persists payment_method in the raw INSERT',
    async (paymentMethod) => {
      // Card bookings are holds until the gateway confirms; cash and transfer
      // are confirmed on creation.
      const expectedStatus =
        paymentMethod === PaymentMethod.card
          ? BookingStatus.pending_payment
          : BookingStatus.confirmed;

      const { service, prisma, slots, notifications, notices } = buildService();
      const slot = slotFor(new Date(Date.now() + 2 * 60 * 60_000));
      openAgenda(prisma);
      slots.generate.mockReturnValue([slot]);
      const tx = installInsertTransaction(
        prisma,
        bookingRow({
          startsAt: new Date(slot.startsAt),
          endsAt: new Date(slot.endsAt),
          paymentMethod,
          status: expectedStatus,
          expiresAt:
            expectedStatus === BookingStatus.pending_payment
              ? new Date(Date.now() + 20 * 60_000)
              : null,
        }),
      );

      const result = await service.createForPlayer(
        USER_ID,
        requestFor(slot, paymentMethod),
      );

      // The controller maps `replay: false` to 201 (see sendBookingResult).
      expect(result.replay).toBe(false);
      expect(result.booking).toEqual(
        expect.objectContaining({
          id: BOOKING_ID,
          playerId: USER_ID,
          createdByUserId: USER_ID,
          status: expectedStatus,
          paymentMethod,
          totalMinor: '25000',
          currency: CURRENCY,
        }),
      );

      expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
      const [sql, ...values] = tx.$executeRaw.mock.calls[0] as [
        TemplateStringsArray,
        ...unknown[],
      ];
      const statement = sql.join('?');
      expect(statement).toContain('"payment_method"');
      expect(statement).toContain('CAST(? AS "PaymentMethod")');
      // The value is a bound parameter, not part of the SQL text.
      expect(values).toContain(paymentMethod);
      // player_id and created_by_user_id both point at the caller.
      expect(values.filter((value) => value === USER_ID)).toHaveLength(2);
      // The price comes from the generated slot, never from the client.
      expect(values).toContain(25_000n);

      const boundStatus = values.find(
        (value) =>
          value === BookingStatus.confirmed ||
          value === BookingStatus.pending_payment,
      );
      expect(boundStatus).toBe(expectedStatus);

      const boundDates = values.filter(
        (value) => value instanceof Date,
      ) as Date[];
      if (expectedStatus === BookingStatus.pending_payment) {
        // startsAt, endsAt and expires_at are the three bound timestamps.
        expect(boundDates).toHaveLength(3);
        expect(
          boundDates.some((date) => date.getTime() > Date.now() + 5 * 60_000),
        ).toBe(true);
      } else {
        // startsAt and endsAt only: the hold column is bound as null.
        expect(boundDates).toHaveLength(2);
        expect(values).toContain(null);
      }

      expect(notifications.notifyCreated).toHaveBeenCalledTimes(1);
      expect(notifications.notifyCreated).toHaveBeenCalledWith(BOOKING_ID);
      expect(notices.createForBooking).toHaveBeenCalledTimes(1);
      expect(notices.createForBooking).toHaveBeenCalledWith(BOOKING_ID);
    },
  );

  it('replays the same key and hash with replay=true and no second INSERT', async () => {
    const { service, prisma, slots, notifications, notices } = buildService();
    const slot = slotFor(new Date(Date.now() + 2 * 60 * 60_000));
    openAgenda(prisma);
    slots.generate.mockReturnValue([slot]);
    const inserted = bookingRow({
      startsAt: new Date(slot.startsAt),
      endsAt: new Date(slot.endsAt),
      paymentMethod: PaymentMethod.card,
      idempotencyKey: IDEMPOTENCY_KEY,
    });
    const tx = installInsertTransaction(prisma, inserted);

    const first = await service.createForPlayer(
      USER_ID,
      requestFor(slot, PaymentMethod.card),
      IDEMPOTENCY_KEY,
    );
    expect(first.replay).toBe(false);

    const [, ...values] = tx.$executeRaw.mock.calls[0] as [
      TemplateStringsArray,
      ...unknown[],
    ];
    expect(values).toContain(IDEMPOTENCY_KEY);
    const requestHash = values.find(
      (value): value is string =>
        typeof value === 'string' && /^[0-9a-f]{64}$/.test(value),
    );
    expect(requestHash).toBe(
      computeBookingRequestHash({
        establishmentId: ESTABLISHMENT_ID,
        spaceId: SPACE_ID,
        playerId: USER_ID,
        startsAt: slot.startsAt,
        endsAt: slot.endsAt,
        paymentMethod: PaymentMethod.card,
      }),
    );

    prisma.booking.findFirst.mockResolvedValue({ ...inserted, requestHash });
    tx.$executeRaw.mockClear();
    tx.booking.findUniqueOrThrow.mockClear();

    const replay = await service.createForPlayer(
      USER_ID,
      requestFor(slot, PaymentMethod.card),
      IDEMPOTENCY_KEY,
    );

    // Same key + same hash: the controller answers 200, never a second 201.
    expect(replay.replay).toBe(true);
    expect(replay.booking).toEqual(
      expect.objectContaining({
        id: BOOKING_ID,
        paymentMethod: PaymentMethod.card,
      }),
    );
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(tx.booking.findUniqueOrThrow).not.toHaveBeenCalled();
    expect(prisma.booking.findFirst).toHaveBeenCalledWith({
      where: { createdByUserId: USER_ID, idempotencyKey: IDEMPOTENCY_KEY },
      select: expect.any(Object),
    });
    // A replay does not resolve the slot again nor email a second time.
    expect(prisma.space.findFirst).toHaveBeenCalledTimes(1);
    expect(notifications.notifyCreated).toHaveBeenCalledTimes(1);
    expect(notices.createForBooking).toHaveBeenCalledTimes(1);
  });

  it.each([
    [BookingStatus.expired, null, 'BOOKING_EXPIRED'],
    [
      BookingStatus.pending_payment,
      new Date(Date.now() - 1_000),
      'BOOKING_EXPIRED',
    ],
    [BookingStatus.cancelled, null, 'INVALID_STATE'],
    [BookingStatus.completed, null, 'INVALID_STATE'],
    [BookingStatus.no_show, null, 'INVALID_STATE'],
  ])(
    'rejects the idempotent replay of a terminal %s booking',
    async (status, expiresAt, code) => {
      const { service, prisma, notifications, notices } = buildService();
      const slot = slotFor(new Date(Date.now() + 2 * 60 * 60_000));
      prisma.space.findUnique.mockResolvedValue({
        id: SPACE_ID,
        establishmentId: ESTABLISHMENT_ID,
      });
      prisma.booking.findFirst.mockResolvedValue(
        bookingRow({
          status,
          expiresAt,
          idempotencyKey: IDEMPOTENCY_KEY,
          requestHash: computeBookingRequestHash({
            establishmentId: ESTABLISHMENT_ID,
            spaceId: SPACE_ID,
            playerId: USER_ID,
            startsAt: slot.startsAt,
            endsAt: slot.endsAt,
            paymentMethod: PaymentMethod.cash,
          }),
        }),
      );

      await expectAppError(
        service.createForPlayer(
          USER_ID,
          requestFor(slot, PaymentMethod.cash),
          IDEMPOTENCY_KEY,
        ),
        409,
        code,
      );

      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(notifications.notifyCreated).not.toHaveBeenCalled();
      expect(notices.createForBooking).not.toHaveBeenCalled();
    },
  );

  it('replays a pending hold while its expiry is still in the future', async () => {
    const { service, prisma } = buildService();
    const slot = slotFor(new Date(Date.now() + 2 * 60 * 60_000));
    prisma.space.findUnique.mockResolvedValue({
      id: SPACE_ID,
      establishmentId: ESTABLISHMENT_ID,
    });
    const row = bookingRow({
      status: BookingStatus.pending_payment,
      expiresAt: new Date(Date.now() + 5 * 60_000),
      idempotencyKey: IDEMPOTENCY_KEY,
      requestHash: computeBookingRequestHash({
        establishmentId: ESTABLISHMENT_ID,
        spaceId: SPACE_ID,
        playerId: USER_ID,
        startsAt: slot.startsAt,
        endsAt: slot.endsAt,
        paymentMethod: PaymentMethod.cash,
      }),
    });
    prisma.booking.findFirst.mockResolvedValue(row);

    const result = await service.createForPlayer(
      USER_ID,
      requestFor(slot, PaymentMethod.cash),
      IDEMPOTENCY_KEY,
    );

    expect(result.replay).toBe(true);
    expect(result.booking.id).toBe(BOOKING_ID);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects the same key when the payment method changes', async () => {
    const { service, prisma } = buildService();
    const slot = slotFor(new Date(Date.now() + 2 * 60 * 60_000));
    prisma.space.findUnique.mockResolvedValue({
      id: SPACE_ID,
      establishmentId: ESTABLISHMENT_ID,
    });
    prisma.booking.findFirst.mockResolvedValue(
      bookingRow({
        paymentMethod: PaymentMethod.cash,
        idempotencyKey: IDEMPOTENCY_KEY,
        requestHash: computeBookingRequestHash({
          establishmentId: ESTABLISHMENT_ID,
          spaceId: SPACE_ID,
          playerId: USER_ID,
          startsAt: slot.startsAt,
          endsAt: slot.endsAt,
          paymentMethod: PaymentMethod.cash,
        }),
      }),
    );

    await expectAppError(
      service.createForPlayer(
        USER_ID,
        requestFor(slot, PaymentMethod.transfer),
        IDEMPOTENCY_KEY,
      ),
      409,
      'IDEMPOTENCY_KEY_REUSED',
    );

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('BookingsService — transiciones de estado, ocupación y soporte', () => {
  /** Establishment with its timezone resolved and no day close in force. */
  function openDay(prisma: PrismaMock): void {
    prisma.establishment.findUnique.mockResolvedValue({ timezone: TIMEZONE });
    prisma.dayClose.findUnique.mockResolvedValue(null);
  }

  /**
   * `transitionStatus` writes inside `prisma.$transaction(async (tx) => ...)`.
   * This double runs the callback so the optimistic `updateMany` and the
   * re-read stay observable.
   */
  function installTransition(
    prisma: PrismaMock,
    updated: Record<string, unknown>,
    changedCount = 1,
  ): {
    $queryRaw: jest.Mock;
    booking: {
      updateMany: jest.Mock;
      findUniqueOrThrow: jest.Mock;
    };
  } {
    const tx = {
      $queryRaw: jest.fn(),
      booking: {
        updateMany: jest.fn().mockResolvedValue({ count: changedCount }),
        findUniqueOrThrow: jest.fn().mockResolvedValue(updated),
      },
    };
    prisma.$transaction.mockImplementation(
      async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
    );
    return tx;
  }

  const ALLOWED_TRANSITIONS: ReadonlyArray<[BookingStatus, BookingStatus]> = [
    [BookingStatus.pending_payment, BookingStatus.confirmed],
    [BookingStatus.pending_payment, BookingStatus.cancelled],
    [BookingStatus.pending_payment, BookingStatus.expired],
    [BookingStatus.confirmed, BookingStatus.checked_in],
    [BookingStatus.confirmed, BookingStatus.cancelled],
    [BookingStatus.confirmed, BookingStatus.no_show],
    [BookingStatus.checked_in, BookingStatus.completed],
  ];

  describe('transitionStatus: transiciones permitidas', () => {
    it.each(ALLOWED_TRANSITIONS)(
      'permite %s -> %s, actualiza el estado y audita booking.status_changed',
      async (from, to) => {
        const { service, prisma, logger, notifications } = buildService();
        const row = bookingRow({
          status: from,
          expiresAt:
            from === BookingStatus.pending_payment
              ? new Date(Date.now() + 10 * 60_000)
              : null,
        });
        openDay(prisma);
        prisma.booking.findFirst.mockResolvedValue(row);
        const tx = installTransition(prisma, { ...row, status: to });

        const result = await service.updateStatus(
          USER_ID,
          ESTABLISHMENT_ID,
          BOOKING_ID,
          to,
        );

        expect(result.status).toBe(to);
        expect(result.totalMinor).toBe('25000');
        expect(prisma.booking.findFirst).toHaveBeenCalledWith({
          where: { id: BOOKING_ID, establishmentId: ESTABLISHMENT_ID },
          select: expect.objectContaining({ status: true, expiresAt: true }),
        });
        // The update is guarded by the status that was read (optimistic lock).
        expect(tx.booking.updateMany).toHaveBeenCalledWith({
          where: {
            id: BOOKING_ID,
            establishmentId: ESTABLISHMENT_ID,
            status: from,
          },
          data: { status: to },
        });
        expect(logger.raw.info).toHaveBeenCalledWith(
          expect.objectContaining({
            event: 'booking.status_changed',
            actorId: USER_ID,
            bookingId: BOOKING_ID,
            fromStatus: from,
            toStatus: to,
            decision: 'allow',
          }),
          'booking.status_changed',
        );

        if (to === BookingStatus.cancelled) {
          expect(notifications.notifyCancelled).toHaveBeenCalledWith(
            BOOKING_ID,
          );
        } else {
          expect(notifications.notifyCancelled).not.toHaveBeenCalled();
        }
      },
    );

    it('permite confirmar un hold cuyo expiresAt todavía no venció', async () => {
      const { service, prisma } = buildService();
      const row = bookingRow({
        status: BookingStatus.pending_payment,
        expiresAt: new Date(Date.now() + 60_000),
      });
      openDay(prisma);
      prisma.booking.findFirst.mockResolvedValue(row);
      installTransition(prisma, {
        ...row,
        status: BookingStatus.confirmed,
      });

      const result = await service.updateStatus(
        USER_ID,
        ESTABLISHMENT_ID,
        BOOKING_ID,
        BookingStatus.confirmed,
      );

      expect(result.status).toBe(BookingStatus.confirmed);
    });
  });

  describe('transitionStatus: rechazos', () => {
    const FORBIDDEN_TRANSITIONS: ReadonlyArray<[BookingStatus, BookingStatus]> =
      [
        [BookingStatus.pending_payment, BookingStatus.checked_in],
        [BookingStatus.pending_payment, BookingStatus.completed],
        [BookingStatus.confirmed, BookingStatus.confirmed],
        [BookingStatus.confirmed, BookingStatus.expired],
        [BookingStatus.checked_in, BookingStatus.cancelled],
        [BookingStatus.completed, BookingStatus.confirmed],
        [BookingStatus.cancelled, BookingStatus.confirmed],
        [BookingStatus.expired, BookingStatus.confirmed],
        [BookingStatus.no_show, BookingStatus.checked_in],
      ];

    it.each(FORBIDDEN_TRANSITIONS)(
      'rechaza %s -> %s con 409 INVALID_STATE sin escribir ni auditar',
      async (from, to) => {
        const { service, prisma, logger } = buildService();
        openDay(prisma);
        prisma.booking.findFirst.mockResolvedValue(bookingRow({ status: from }));

        const error = await expectAppError(
          service.updateStatus(USER_ID, ESTABLISHMENT_ID, BOOKING_ID, to),
          409,
          'INVALID_STATE',
        );

        expect(error.message).toContain('no puede pasar');
        expect(prisma.$transaction).not.toHaveBeenCalled();
        expect(logger.raw.info).not.toHaveBeenCalled();
      },
    );

    it('responde 404 BOOKING_NOT_FOUND cuando la reserva no existe en el tenant', async () => {
      const { service, prisma } = buildService();
      prisma.booking.findFirst.mockResolvedValue(null);

      await expectAppError(
        service.updateStatus(
          USER_ID,
          ESTABLISHMENT_ID,
          BOOKING_ID,
          BookingStatus.cancelled,
        ),
        404,
        'BOOKING_NOT_FOUND',
      );

      expect(prisma.establishment.findUnique).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('responde 404 ESTABLISHMENT_NOT_FOUND cuando la sede de la reserva ya no existe', async () => {
      const { service, prisma } = buildService();
      prisma.booking.findFirst.mockResolvedValue(bookingRow());
      prisma.establishment.findUnique.mockResolvedValue(null);

      await expectAppError(
        service.updateStatus(
          USER_ID,
          ESTABLISHMENT_ID,
          BOOKING_ID,
          BookingStatus.cancelled,
        ),
        404,
        'ESTABLISHMENT_NOT_FOUND',
      );

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('rechaza confirmar un hold vencido con 409 BOOKING_EXPIRED', async () => {
      const { service, prisma } = buildService();
      openDay(prisma);
      prisma.booking.findFirst.mockResolvedValue(
        bookingRow({
          status: BookingStatus.pending_payment,
          expiresAt: new Date(Date.now() - 1_000),
        }),
      );

      await expectAppError(
        service.updateStatus(
          USER_ID,
          ESTABLISHMENT_ID,
          BOOKING_ID,
          BookingStatus.confirmed,
        ),
        409,
        'BOOKING_EXPIRED',
      );

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('responde 409 INVALID_STATE si la reserva cambió de estado entre la lectura y el update', async () => {
      const { service, prisma, logger, notifications } = buildService();
      const row = bookingRow({ status: BookingStatus.confirmed });
      openDay(prisma);
      prisma.booking.findFirst.mockResolvedValue(row);
      installTransition(prisma, { ...row, status: BookingStatus.checked_in }, 0);

      const error = await expectAppError(
        service.updateStatus(
          USER_ID,
          ESTABLISHMENT_ID,
          BOOKING_ID,
          BookingStatus.checked_in,
        ),
        409,
        'INVALID_STATE',
      );

      expect(error.message).toContain('cambió de estado');
      expect(logger.raw.info).not.toHaveBeenCalled();
      expect(notifications.notifyCancelled).not.toHaveBeenCalled();
    });

    it('responde 409 BOOKING_BUSY si el checkout retiene la fila', async () => {
      const { service, prisma, logger, notifications } = buildService();
      const row = bookingRow({ status: BookingStatus.confirmed });
      openDay(prisma);
      prisma.booking.findFirst.mockResolvedValue(row);
      const tx = installTransition(prisma, {
        ...row,
        status: BookingStatus.cancelled,
      });
      tx.booking.updateMany.mockRejectedValue({
        code: 'P2010',
        meta: { code: '55P03' },
      });

      await expectAppError(
        service.updateStatus(
          USER_ID,
          ESTABLISHMENT_ID,
          BOOKING_ID,
          BookingStatus.cancelled,
        ),
        409,
        'BOOKING_BUSY',
      );

      expect(logger.raw.info).not.toHaveBeenCalled();
      expect(notifications.notifyCancelled).not.toHaveBeenCalled();
    });
  });

  describe('assertBookingDayOpen', () => {
    it('bloquea el cambio cuando el día local de la reserva está cerrado', async () => {
      const { service, prisma } = buildService();
      prisma.establishment.findUnique.mockResolvedValue({ timezone: TIMEZONE });
      // 23:30 local: el cierre se busca por el día local, no por el día UTC.
      const startsAt = wallClockToUtc('2030-01-15', 23 * 60 + 30, TIMEZONE)
        .instant;
      prisma.booking.findFirst.mockResolvedValue(bookingRow({ startsAt }));
      prisma.dayClose.findUnique.mockResolvedValue({
        reopenedAt: null,
      });

      await expectAppError(
        service.updateStatus(
          USER_ID,
          ESTABLISHMENT_ID,
          BOOKING_ID,
          BookingStatus.cancelled,
        ),
        409,
        'DAY_CLOSED',
      );

      expect(prisma.dayClose.findUnique).toHaveBeenCalledWith({
        where: {
          establishmentId_date: {
            establishmentId: ESTABLISHMENT_ID,
            date: new Date('2030-01-15T00:00:00.000Z'),
          },
        },
        select: { reopenedAt: true },
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('permite el cambio cuando el cierre del día fue reabierto', async () => {
      const { service, prisma } = buildService();
      const row = bookingRow();
      prisma.establishment.findUnique.mockResolvedValue({ timezone: TIMEZONE });
      prisma.booking.findFirst.mockResolvedValue(row);
      prisma.dayClose.findUnique.mockResolvedValue({
        reopenedAt: new Date('2030-01-15T12:00:00.000Z'),
      });
      installTransition(prisma, { ...row, status: BookingStatus.cancelled });

      const result = await service.updateStatus(
        USER_ID,
        ESTABLISHMENT_ID,
        BOOKING_ID,
        BookingStatus.cancelled,
      );

      expect(result.status).toBe(BookingStatus.cancelled);
    });
  });

  describe('approve / deny', () => {
    it('approve confirma el hold y audita booking.approved', async () => {
      const { service, prisma, logger } = buildService();
      const row = bookingRow({
        status: BookingStatus.pending_payment,
        expiresAt: new Date(Date.now() + 10 * 60_000),
      });
      openDay(prisma);
      prisma.booking.findFirst.mockResolvedValue(row);
      const tx = installTransition(prisma, {
        ...row,
        status: BookingStatus.confirmed,
      });

      const result = await service.approve(
        USER_ID,
        ESTABLISHMENT_ID,
        BOOKING_ID,
      );

      expect(result.status).toBe(BookingStatus.confirmed);
      expect(tx.booking.updateMany).toHaveBeenCalledWith({
        where: {
          id: BOOKING_ID,
          establishmentId: ESTABLISHMENT_ID,
          status: BookingStatus.pending_payment,
        },
        data: { status: BookingStatus.confirmed },
      });
      expect(logger.raw.info).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'booking.approved' }),
        'booking.approved',
      );
    });

    it('approve programa los recordatorios del cliente', async () => {
      const { service, prisma, reminders } = buildService();
      const row = bookingRow({
        status: BookingStatus.pending_payment,
        expiresAt: new Date(Date.now() + 10 * 60_000),
      });
      openDay(prisma);
      prisma.booking.findFirst.mockResolvedValue(row);
      installTransition(prisma, {
        ...row,
        status: BookingStatus.confirmed,
      });

      await service.approve(USER_ID, ESTABLISHMENT_ID, BOOKING_ID);

      expect(reminders.scheduleForBooking).toHaveBeenCalledWith(BOOKING_ID);
    });

    it('deny no libera la cancha de un partido', async () => {
      const { service, prisma } = buildService();
      const row = bookingRow({
        status: BookingStatus.confirmed,
        matchSchedule: { id: 'block-1' },
      });
      openDay(prisma);
      prisma.booking.findFirst.mockResolvedValue(row);

      await expect(
        service.deny(USER_ID, ESTABLISHMENT_ID, BOOKING_ID),
      ).rejects.toMatchObject({
        code: 'BOOKING_LINKED_TO_MATCH',
        status: 409,
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('deny cancela, audita booking.denied y avisa la cancelación', async () => {
      const { service, prisma, logger, notifications, notices } = buildService();
      const row = bookingRow({ status: BookingStatus.confirmed });
      openDay(prisma);
      prisma.booking.findFirst.mockResolvedValue(row);
      const tx = installTransition(prisma, {
        ...row,
        status: BookingStatus.cancelled,
      });

      const result = await service.deny(USER_ID, ESTABLISHMENT_ID, BOOKING_ID);

      expect(result.status).toBe(BookingStatus.cancelled);
      expect(logger.raw.info).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'booking.denied' }),
        'booking.denied',
      );
      expect(notifications.notifyCancelled).toHaveBeenCalledWith(BOOKING_ID);
      // La denegación persiste su aviso dentro de la misma transacción.
      expect(notices.createForStatusChange).toHaveBeenCalledWith(
        tx,
        BOOKING_ID,
        BookingStatus.cancelled,
      );
    });
  });

  describe('assertActivePlayer', () => {
    function tenantRequest() {
      const startsAt = new Date(Date.now() + 2 * 60 * 60_000);
      return {
        spaceId: SPACE_ID,
        playerId: OTHER_USER_ID,
        paymentMethod: PaymentMethod.cash,
        startsAt: startsAt.toISOString(),
        endsAt: new Date(startsAt.getTime() + 60 * 60_000).toISOString(),
      };
    }

    it('rechaza un jugador inexistente con 404 USER_NOT_FOUND antes de resolver la franja', async () => {
      const { service, prisma } = buildService();
      prisma.space.findFirst.mockResolvedValue({
        id: SPACE_ID,
        establishmentId: ESTABLISHMENT_ID,
      });
      prisma.user.findUnique.mockResolvedValue(null);

      await expectAppError(
        service.createForTenant(USER_ID, ESTABLISHMENT_ID, tenantRequest()),
        404,
        'USER_NOT_FOUND',
      );

      // Only the tenant space lookup ran; the slot resolver never did.
      expect(prisma.space.findFirst).toHaveBeenCalledTimes(1);
    });

    it('rechaza un jugador suspendido con 404 USER_NOT_FOUND', async () => {
      const { service, prisma } = buildService();
      prisma.space.findFirst.mockResolvedValue({
        id: SPACE_ID,
        establishmentId: ESTABLISHMENT_ID,
      });
      prisma.user.findUnique.mockResolvedValue({ status: UserStatus.suspended });

      await expectAppError(
        service.createForTenant(USER_ID, ESTABLISHMENT_ID, tenantRequest()),
        404,
        'USER_NOT_FOUND',
      );

      expect(prisma.user.findUnique).toHaveBeenCalledWith({
        where: { id: OTHER_USER_ID },
        select: { status: true },
      });
    });

    it('acepta un jugador activo y continúa con la resolución de la franja', async () => {
      const { service, prisma } = buildService();
      prisma.space.findFirst
        .mockResolvedValueOnce({
          id: SPACE_ID,
          establishmentId: ESTABLISHMENT_ID,
        })
        .mockResolvedValueOnce(null);
      prisma.user.findUnique.mockResolvedValue({ status: UserStatus.active });

      // It gets past the player check and dies on the slot lookup instead.
      await expectAppError(
        service.createForTenant(USER_ID, ESTABLISHMENT_ID, tenantRequest()),
        404,
        'SPACE_NOT_FOUND',
      );

      expect(prisma.space.findFirst).toHaveBeenCalledTimes(2);
    });
  });

  interface PrivateBookingMethods {
    loadOccupiedRanges(
      spaceId: string,
      localDate: string,
      timezone: string,
    ): Promise<Array<{ startsAt: Date; endsAt: Date }>>;
    loadAlternatives(resolved: unknown): Promise<
      Array<{
        startsAt: string;
        endsAt: string;
        priceMinor: string;
        currency: string;
      }>
    >;
  }

  function privateMethods(
    service: BookingsService | BookingInsertService,
  ): PrivateBookingMethods {
    return service as unknown as PrivateBookingMethods;
  }

  describe('loadOccupiedRanges', () => {
    type FindManyArgs = {
      where: {
        spaceId: string;
        startsAt: { lt: Date };
        endsAt: { gt: Date };
        OR: Array<Record<string, unknown>>;
      };
      select: { startsAt: true; endsAt: true };
    };

    it('consulta el día local completo y solo los estados que bloquean la franja', async () => {
      const { inserts, prisma } = buildService();
      prisma.booking.findMany.mockResolvedValue([]);
      const before = Date.now();

      await privateMethods(inserts).loadOccupiedRanges(
        SPACE_ID,
        '2030-01-15',
        TIMEZONE,
      );

      const after = Date.now();
      const call = prisma.booking.findMany.mock.calls[0][0] as FindManyArgs;

      expect(call.where).toEqual({
        spaceId: SPACE_ID,
        startsAt: { lt: wallClockToUtc('2030-01-15', 1440, TIMEZONE).instant },
        endsAt: { gt: wallClockToUtc('2030-01-15', 0, TIMEZONE).instant },
        OR: [
          {
            status: {
              in: [BookingStatus.confirmed, BookingStatus.checked_in],
            },
          },
          {
            status: BookingStatus.pending_payment,
            expiresAt: { gt: expect.any(Date) },
          },
        ],
      });
      expect(call.select).toEqual({ startsAt: true, endsAt: true });

      // A hold only blocks while its expiry is still in the future.
      const holdExpiry = (call.where.OR[1] as { expiresAt: { gt: Date } })
        .expiresAt.gt;
      expect(holdExpiry.getTime()).toBeGreaterThanOrEqual(before);
      expect(holdExpiry.getTime()).toBeLessThanOrEqual(after);
    });

    it('devuelve los rangos ocupados que entrega la base', async () => {
      const { inserts, prisma } = buildService();
      const occupied = [
        {
          startsAt: wallClockToUtc('2030-01-15', 9 * 60, TIMEZONE).instant,
          endsAt: wallClockToUtc('2030-01-15', 10 * 60, TIMEZONE).instant,
        },
        {
          startsAt: wallClockToUtc('2030-01-15', 12 * 60, TIMEZONE).instant,
          endsAt: wallClockToUtc('2030-01-15', 13 * 60, TIMEZONE).instant,
        },
      ];
      prisma.booking.findMany.mockResolvedValue(occupied);

      const ranges = await privateMethods(inserts).loadOccupiedRanges(
        SPACE_ID,
        '2030-01-15',
        TIMEZONE,
      );

      expect(ranges).toEqual(occupied);
    });

    it('respeta el día de 23 horas cuando la zona cambia de horario', async () => {
      const { inserts, prisma } = buildService();
      prisma.booking.findMany.mockResolvedValue([]);

      // 2030-03-10 in America/New_York is a DST start day.
      await privateMethods(inserts).loadOccupiedRanges(
        SPACE_ID,
        '2030-03-10',
        'America/New_York',
      );

      const call = prisma.booking.findMany.mock.calls[0][0] as FindManyArgs;
      expect(call.where.startsAt.lt.getTime() - call.where.endsAt.gt.getTime()).toBe(
        23 * 60 * 60_000,
      );
    });
  });

  describe('loadAlternatives', () => {
    function slot(minutes: number) {
      const startsAt = wallClockToUtc('2030-01-15', minutes, TIMEZONE).instant;
      return {
        startsAt: startsAt.toISOString(),
        endsAt: new Date(startsAt.getTime() + 60 * 60_000).toISOString(),
        priceMinor: '25000',
        currency: CURRENCY,
        available: true as const,
      };
    }

    it('excluye la franja pedida y las ocupadas, ordena por cercanía y limita a tres', async () => {
      const { inserts, prisma } = buildService();
      const requested = slot(10 * 60);
      const occupiedStart = wallClockToUtc(
        '2030-01-15',
        11 * 60,
        TIMEZONE,
      ).instant;
      prisma.booking.findMany.mockResolvedValue([
        {
          startsAt: occupiedStart,
          endsAt: new Date(occupiedStart.getTime() + 60 * 60_000),
        },
      ]);

      const alternatives = await privateMethods(inserts).loadAlternatives({
        spaceId: SPACE_ID,
        localDate: '2030-01-15',
        timezone: TIMEZONE,
        startsAtIso: requested.startsAt,
        endsAtIso: requested.endsAt,
        allSlots: [
          slot(14 * 60),
          requested,
          slot(11 * 60),
          slot(9 * 60),
          slot(8 * 60),
          slot(12 * 60),
        ],
      });

      // 11:00 is occupied, 10:00 is the slot the caller asked for.
      expect(alternatives.map((alternative) => alternative.startsAt)).toEqual([
        slot(9 * 60).startsAt,
        slot(8 * 60).startsAt,
        slot(12 * 60).startsAt,
      ]);
      expect(alternatives[0]).toEqual({
        startsAt: slot(9 * 60).startsAt,
        endsAt: slot(9 * 60).endsAt,
        priceMinor: '25000',
        currency: CURRENCY,
      });
    });

    it('devuelve una lista vacía cuando todas las franjas están ocupadas o es la pedida', async () => {
      const { inserts, prisma } = buildService();
      const requested = slot(10 * 60);
      prisma.booking.findMany.mockResolvedValue([
        {
          startsAt: new Date(requested.startsAt),
          endsAt: new Date(requested.endsAt),
        },
      ]);

      const alternatives = await privateMethods(inserts).loadAlternatives({
        spaceId: SPACE_ID,
        localDate: '2030-01-15',
        timezone: TIMEZONE,
        startsAtIso: requested.startsAt,
        endsAtIso: requested.endsAt,
        allSlots: [requested],
      });

      expect(alternatives).toEqual([]);
    });
  });
});

describe('BookingsService — creación, cancelación y resolución de franjas', () => {
  const TZ = TIMEZONE;

  function activeSpace(overrides: Record<string, unknown> = {}) {
    return {
      id: SPACE_ID,
      establishmentId: ESTABLISHMENT_ID,
      slotMinutes: 60,
      bufferMinutes: 0,
      basePriceMinor: 20_000n,
      status: SpaceStatus.active,
      establishment: {
        timezone: TZ,
        currency: CURRENCY,
        status: EstablishmentStatus.active,
      },
      operatingHours: [],
      priceRules: [],
      ...overrides,
    };
  }

  function slotAt(startsAt: Date, priceMinor = '30000') {
    return {
      startsAt: startsAt.toISOString(),
      endsAt: new Date(startsAt.getTime() + 60 * 60_000).toISOString(),
      priceMinor,
      currency: CURRENCY,
      available: true as const,
    };
  }

  type Slot = ReturnType<typeof slotAt>;

  function requestFor(
    slot: Slot,
    paymentMethod: PaymentMethod = PaymentMethod.cash,
  ) {
    return {
      spaceId: SPACE_ID,
      paymentMethod,
      startsAt: slot.startsAt,
      endsAt: slot.endsAt,
    };
  }

  interface TxMock {
    $executeRaw: jest.Mock;
    $queryRaw: jest.Mock;
    booking: { updateManyAndReturn: jest.Mock; findUniqueOrThrow: jest.Mock };
  }

  /** Runs the `$transaction(callback)` of `insertBooking` against a fake tx. */
  function installTx(
    prisma: PrismaMock,
    row: Record<string, unknown>,
    transferRows: Array<{ transfer_key: string | null }> = [
      { transfer_key: 'llave-transferencia' },
    ],
  ): TxMock {
    const tx: TxMock = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRaw: jest.fn().mockResolvedValue(transferRows),
      booking: {
        updateManyAndReturn: jest.fn().mockResolvedValue([]),
        findUniqueOrThrow: jest.fn().mockResolvedValue(row),
      },
    };
    prisma.$transaction.mockImplementation(
      async (callback: (client: TxMock) => Promise<unknown>) => callback(tx),
    );
    return tx;
  }

  /** Own route: space lookup, active space, slot grid and open day. */
  function openOwnAgenda(
    prisma: PrismaMock,
    slots: { generate: jest.Mock },
    generated: Slot[],
  ): void {
    prisma.space.findUnique.mockResolvedValue({
      id: SPACE_ID,
      establishmentId: ESTABLISHMENT_ID,
    });
    prisma.space.findFirst.mockResolvedValue(activeSpace());
    prisma.scheduleException.findFirst.mockResolvedValue(null);
    prisma.dayClose.findUnique.mockResolvedValue(null);
    prisma.booking.findMany.mockResolvedValue([]);
    slots.generate.mockReturnValue(generated);
  }

  function insertValues(tx: TxMock, callIndex = 0): unknown[] {
    const [, ...values] = tx.$executeRaw.mock.calls[callIndex] as [
      TemplateStringsArray,
      ...unknown[],
    ];
    return values;
  }

  const CREATED_ROW = () =>
    bookingRow({
      startsAt: new Date(Date.now() + 2 * 60 * 60_000),
      endsAt: new Date(Date.now() + 3 * 60 * 60_000),
      totalMinor: 30_000n,
    });

  describe('resolveBookableSlot', () => {
    it('consulta la cancha con todo el contexto de precio y sin tenant en /me', async () => {
      const { service, prisma, slots } = buildService();
      const startsAt = wallClockToUtc('2027-01-15', 10 * 60, TZ).instant;
      const slot = slotAt(startsAt);
      openOwnAgenda(prisma, slots, [slot]);
      installTx(prisma, CREATED_ROW());

      await service.createForPlayer(USER_ID, requestFor(slot));

      expect(prisma.space.findUnique).toHaveBeenCalledWith({
        where: { id: SPACE_ID },
        select: { id: true, establishmentId: true },
      });
      expect(prisma.space.findFirst).toHaveBeenCalledWith({
        where: { id: SPACE_ID },
        select: {
          id: true,
          establishmentId: true,
          slotMinutes: true,
          bufferMinutes: true,
          basePriceMinor: true,
          status: true,
          establishment: {
            select: { timezone: true, currency: true, status: true },
          },
          operatingHours: {
            select: {
              dayOfWeek: true,
              opensAtMinutes: true,
              closesAtMinutes: true,
            },
          },
          priceRules: {
            select: {
              id: true,
              dayOfWeek: true,
              startsAtMinutes: true,
              endsAtMinutes: true,
              amountMinor: true,
              currency: true,
              priority: true,
            },
          },
        },
      });
      expect(slots.generate).toHaveBeenCalledWith({
        space: {
          id: SPACE_ID,
          slotMinutes: 60,
          bufferMinutes: 0,
          basePriceMinor: 20_000n,
        },
        timezone: TZ,
        date: '2027-01-15',
        currency: CURRENCY,
        operatingHours: [],
        exception: null,
        priceRules: [],
      });
    });

    it('resuelve la fecha local de la sede, no la fecha UTC', async () => {
      const { service, prisma, slots } = buildService();
      // 2027-01-15T03:00Z is still 2027-01-14 in America/Bogota.
      const startsAt = new Date('2027-01-15T03:00:00.000Z');
      const slot = slotAt(startsAt);
      openOwnAgenda(prisma, slots, [slot]);
      installTx(prisma, CREATED_ROW());

      await service.createForPlayer(USER_ID, requestFor(slot));

      expect(slots.generate).toHaveBeenCalledWith(
        expect.objectContaining({ date: '2027-01-14' }),
      );
      expect(prisma.scheduleException.findFirst).toHaveBeenCalledWith({
        where: { spaceId: SPACE_ID, date: new Date('2027-01-14T00:00:00.000Z') },
        select: {
          isClosed: true,
          opensAtMinutes: true,
          closesAtMinutes: true,
          reason: true,
        },
      });
    });

    it('pasa la excepción del día al generador de franjas', async () => {
      const { service, prisma, slots } = buildService();
      const startsAt = wallClockToUtc('2027-01-15', 10 * 60, TZ).instant;
      const slot = slotAt(startsAt);
      openOwnAgenda(prisma, slots, [slot]);
      prisma.scheduleException.findFirst.mockResolvedValue({
        isClosed: true,
        opensAtMinutes: 600,
        closesAtMinutes: 720,
        reason: 'Mantenimiento',
      });
      installTx(prisma, CREATED_ROW());

      await service.createForPlayer(USER_ID, requestFor(slot));

      expect(slots.generate).toHaveBeenCalledWith(
        expect.objectContaining({
          date: '2027-01-15',
          exception: {
            date: '2027-01-15',
            isClosed: true,
            opensAtMinutes: 600,
            closesAtMinutes: 720,
            reason: 'Mantenimiento',
          },
        }),
      );
    });

    it('rechaza una franja que el horario no genera con 400 VALIDATION_ERROR', async () => {
      const { service, prisma, slots } = buildService();
      const slot = slotAt(new Date(Date.now() + 2 * 60 * 60_000));
      openOwnAgenda(prisma, slots, []);
      const tx = installTx(prisma, CREATED_ROW());

      const error = await expectAppError(
        service.createForPlayer(USER_ID, requestFor(slot)),
        400,
        'VALIDATION_ERROR',
      );

      expect(error.message).toBe(
        'startsAt/endsAt no corresponden a una franja disponible del horario.',
      );
      expect(error.details).toEqual([
        { field: 'startsAt', constraints: ['isGeneratedSlot'] },
      ]);
      expect(tx.$executeRaw).not.toHaveBeenCalled();
    });

    it('responde 404 cuando la cancha no está activa', async () => {
      const { service, prisma, slots } = buildService();
      const slot = slotAt(new Date(Date.now() + 2 * 60 * 60_000));
      openOwnAgenda(prisma, slots, [slot]);
      prisma.space.findFirst.mockResolvedValue(
        activeSpace({ status: SpaceStatus.maintenance }),
      );

      await expectAppError(
        service.createForPlayer(USER_ID, requestFor(slot)),
        404,
        'SPACE_NOT_FOUND',
      );

      expect(slots.generate).not.toHaveBeenCalled();
    });

    it('cobra el precio y la moneda de la franja, no el precio base de la cancha', async () => {
      const { service, prisma, slots } = buildService();
      const slot = slotAt(new Date(Date.now() + 2 * 60 * 60_000), '31000');
      openOwnAgenda(prisma, slots, [slot]);
      const tx = installTx(
        prisma,
        bookingRow({
          startsAt: new Date(slot.startsAt),
          endsAt: new Date(slot.endsAt),
          totalMinor: 31_000n,
        }),
      );

      const result = await service.createForPlayer(USER_ID, requestFor(slot));

      expect(result.booking.totalMinor).toBe('31000');
      expect(insertValues(tx)).toContain(31_000n);
      expect(insertValues(tx)).not.toContain(20_000n);
    });

    it('acepta una reserva extendida: suma las franjas y conserva la duración elegida', async () => {
      const { service, prisma, slots } = buildService();
      const startsAt = new Date(Date.now() + 2 * 60 * 60_000);
      const first = slotAt(startsAt, '30000');
      const second = slotAt(
        new Date(startsAt.getTime() + 60 * 60_000),
        '25000',
      );
      openOwnAgenda(prisma, slots, [first, second]);
      const tx = installTx(
        prisma,
        bookingRow({
          startsAt: new Date(first.startsAt),
          endsAt: new Date(second.endsAt),
          totalMinor: 55_000n,
        }),
      );

      const result = await service.createForPlayer(USER_ID, {
        spaceId: SPACE_ID,
        paymentMethod: PaymentMethod.cash,
        startsAt: first.startsAt,
        endsAt: second.endsAt,
      });

      expect(result.booking.totalMinor).toBe('55000');
      const values = insertValues(tx);
      // El importe persistido es la suma de las dos franjas, nunca el de una.
      expect(values).toContain(55_000n);
      expect(values).not.toContain(30_000n);
      // El fin elegido se guarda tal cual: la reserva no se recorta a una hora.
      expect(
        values.some(
          (value) =>
            value instanceof Date &&
            value.getTime() === new Date(second.endsAt).getTime(),
        ),
      ).toBe(true);
    });

    it('rechaza con validación un rango cuyo total desborda BIGINT antes de insertar', async () => {
      const { service, prisma, slots } = buildService();
      const startsAt = new Date(Date.now() + 2 * 60 * 60_000);
      // Dos franjas de importe válido por separado pero cuya suma supera
      // 9223372036854775807: PostgreSQL responde un error interno al insertar.
      const huge = '9223372036854775807';
      const first = slotAt(startsAt, huge);
      const second = slotAt(new Date(startsAt.getTime() + 60 * 60_000), huge);
      openOwnAgenda(prisma, slots, [first, second]);

      const error = await expectAppError(
        service.createForPlayer(USER_ID, {
          spaceId: SPACE_ID,
          paymentMethod: PaymentMethod.cash,
          startsAt: first.startsAt,
          endsAt: second.endsAt,
        }),
        400,
        'VALIDATION_ERROR',
      );

      expect(error.details).toEqual([
        { field: 'endsAt', constraints: ['maxTotalMinor'] },
      ]);
      // La validación ocurre antes de abrir la transacción del alta.
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('mantiene el total cero con tarjeta rechazado aunque el rango sea válido', async () => {
      const { service, prisma, slots } = buildService();
      const startsAt = new Date(Date.now() + 2 * 60 * 60_000);
      const first = slotAt(startsAt, '0');
      const second = slotAt(new Date(startsAt.getTime() + 60 * 60_000), '0');
      openOwnAgenda(prisma, slots, [first, second]);

      await expectAppError(
        service.createForPlayer(USER_ID, {
          spaceId: SPACE_ID,
          paymentMethod: PaymentMethod.card,
          startsAt: first.startsAt,
          endsAt: second.endsAt,
        }),
        422,
        'CARD_PAYMENT_TOTAL_REQUIRED',
      );

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });

  describe('insertBooking', () => {
    it('traduce una violación de llave foránea en 404 SPACE_NOT_FOUND', async () => {
      const { service, prisma, slots } = buildService();
      const slot = slotAt(new Date(Date.now() + 2 * 60 * 60_000));
      openOwnAgenda(prisma, slots, [slot]);
      const tx = installTx(prisma, CREATED_ROW());
      tx.$executeRaw.mockRejectedValueOnce({ code: '23503' });

      await expectAppError(
        service.createForPlayer(USER_ID, requestFor(slot)),
        404,
        'SPACE_NOT_FOUND',
      );

      expect(prisma.booking.findFirst).not.toHaveBeenCalled();
    });

    it('traduce una violación de exclusión en 409 SLOT_TAKEN con alternativas', async () => {
      const { service, prisma, slots } = buildService();
      const startsAt = new Date(Date.now() + 2 * 60 * 60_000);
      const slot = slotAt(startsAt);
      const alternative = slotAt(new Date(startsAt.getTime() + 2 * 60 * 60_000));
      openOwnAgenda(prisma, slots, [slot, alternative]);
      const tx = installTx(prisma, CREATED_ROW());
      tx.$executeRaw.mockRejectedValueOnce({ code: '23P01' });

      const error = await expectAppError(
        service.createForPlayer(USER_ID, requestFor(slot)),
        409,
        'SLOT_TAKEN',
      );

      expect(error.details).toEqual({
        spaceId: SPACE_ID,
        alternatives: [
          {
            startsAt: alternative.startsAt,
            endsAt: alternative.endsAt,
            priceMinor: '30000',
            currency: CURRENCY,
          },
        ],
      });
    });

    it('da prioridad a la idempotencia sobre la violación de exclusión', async () => {
      const { service, prisma, slots } = buildService();
      const key = 'booking-retry-exclusion';
      const startsAt = new Date(Date.now() + 2 * 60 * 60_000);
      const slot = slotAt(startsAt);
      const hash = computeBookingRequestHash({
        establishmentId: ESTABLISHMENT_ID,
        spaceId: SPACE_ID,
        playerId: USER_ID,
        startsAt: slot.startsAt,
        endsAt: slot.endsAt,
        paymentMethod: PaymentMethod.cash,
      });
      openOwnAgenda(prisma, slots, [slot]);
      prisma.booking.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(
          bookingRow({ idempotencyKey: key, requestHash: hash }),
        );
      const tx = installTx(prisma, CREATED_ROW());
      tx.$executeRaw.mockRejectedValueOnce({ code: '23P01' });

      const result = await service.createForPlayer(
        USER_ID,
        requestFor(slot),
        key,
      );

      expect(result.replay).toBe(true);
      expect(result.booking.id).toBe(BOOKING_ID);
    });

    it('da prioridad a la idempotencia sobre el choque de código público', async () => {
      const { service, prisma, slots } = buildService();
      const key = 'booking-retry-unique';
      const startsAt = new Date(Date.now() + 2 * 60 * 60_000);
      const slot = slotAt(startsAt);
      const hash = computeBookingRequestHash({
        establishmentId: ESTABLISHMENT_ID,
        spaceId: SPACE_ID,
        playerId: USER_ID,
        startsAt: slot.startsAt,
        endsAt: slot.endsAt,
        paymentMethod: PaymentMethod.cash,
      });
      openOwnAgenda(prisma, slots, [slot]);
      prisma.booking.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(
          bookingRow({ idempotencyKey: key, requestHash: hash }),
        );
      const tx = installTx(prisma, CREATED_ROW());
      tx.$executeRaw.mockRejectedValueOnce({ code: '23505' });

      const result = await service.createForPlayer(
        USER_ID,
        requestFor(slot),
        key,
      );

      expect(result.replay).toBe(true);
      expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    });

    it('regenera el código público cuando choca y reintenta el INSERT', async () => {
      const { service, prisma, slots } = buildService();
      const slot = slotAt(new Date(Date.now() + 2 * 60 * 60_000));
      openOwnAgenda(prisma, slots, [slot]);
      const tx = installTx(prisma, CREATED_ROW());
      tx.$executeRaw
        .mockRejectedValueOnce({ code: '23505' })
        .mockResolvedValueOnce(1);

      const result = await service.createForPlayer(USER_ID, requestFor(slot));

      expect(result.replay).toBe(false);
      expect(tx.$executeRaw).toHaveBeenCalledTimes(2);
      const firstCode = insertValues(tx, 0)[1];
      const secondCode = insertValues(tx, 1)[1];
      expect(String(firstCode)).toMatch(/^BK[0-9A-F]{20}$/);
      expect(secondCode).not.toBe(firstCode);
    });

    it('reintenta como máximo tres veces y propaga el error de la base', async () => {
      const { service, prisma, slots } = buildService();
      const slot = slotAt(new Date(Date.now() + 2 * 60 * 60_000));
      openOwnAgenda(prisma, slots, [slot]);
      const tx = installTx(prisma, CREATED_ROW());
      tx.$executeRaw.mockRejectedValue({ code: '23505' });

      await expect(
        service.createForPlayer(USER_ID, requestFor(slot)),
      ).rejects.toMatchObject({ code: '23505' });

      // MAX_IDEMPOTENCY_INSERT_ATTEMPTS: three tries, no infinite loop.
      expect(tx.$executeRaw).toHaveBeenCalledTimes(3);
    });

    it('congela la llave de transferencia al crear una reserva por transferencia', async () => {
      const { service, prisma, slots } = buildService();
      const slot = slotAt(new Date(Date.now() + 2 * 60 * 60_000));
      openOwnAgenda(prisma, slots, [slot]);
      const tx = installTx(prisma, CREATED_ROW(), [
        { transfer_key: 'llave-congelada' },
      ]);

      await service.createForPlayer(
        USER_ID,
        requestFor(slot, PaymentMethod.transfer),
      );

      const queries = tx.$queryRaw.mock.calls.map(([sql]) => String(sql));
      expect(queries.filter((sql) => sql.includes('FOR SHARE'))).toHaveLength(1);
      expect(queries.some((sql) => sql.includes('lock_timeout'))).toBe(true);
      expect(insertValues(tx)).toContain('llave-congelada');
    });

    it('rechaza una reserva por transferencia si la sede no tiene llave', async () => {
      const { service, prisma, slots } = buildService();
      const slot = slotAt(new Date(Date.now() + 2 * 60 * 60_000));
      openOwnAgenda(prisma, slots, [slot]);
      installTx(prisma, CREATED_ROW(), [{ transfer_key: null }]);

      await expectAppError(
        service.createForPlayer(
          USER_ID,
          requestFor(slot, PaymentMethod.transfer),
        ),
        422,
        'TRANSFER_KEY_REQUIRED',
      );
    });

    it('responde 404 si la sede desapareció al congelar la llave', async () => {
      const { service, prisma, slots } = buildService();
      const slot = slotAt(new Date(Date.now() + 2 * 60 * 60_000));
      openOwnAgenda(prisma, slots, [slot]);
      installTx(prisma, CREATED_ROW(), []);

      await expectAppError(
        service.createForPlayer(
          USER_ID,
          requestFor(slot, PaymentMethod.transfer),
        ),
        404,
        'ESTABLISHMENT_NOT_FOUND',
      );
    });

    it('no bloquea la llave en pagos que no son transferencia y audita la creación', async () => {
      const { service, prisma, slots, logger } = buildService();
      const slot = slotAt(new Date(Date.now() + 2 * 60 * 60_000));
      openOwnAgenda(prisma, slots, [slot]);
      const tx = installTx(prisma, CREATED_ROW());

      await service.createForPlayer(USER_ID, requestFor(slot));

      const queries = tx.$queryRaw.mock.calls.map(([sql]) => String(sql));
      expect(queries.some((sql) => sql.includes('FOR SHARE'))).toBe(false);
      expect(queries).toHaveLength(1);
      expect(tx.booking.findUniqueOrThrow).toHaveBeenCalledWith({
        where: { id: expect.any(String) },
        select: expect.objectContaining({ id: true, playerId: true }),
      });
      expect(logger.raw.info).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'booking.created',
          actorId: USER_ID,
          bookingId: BOOKING_ID,
          playerId: USER_ID,
          status: BookingStatus.confirmed,
        }),
        'booking.created',
      );
    });

    it('retira holds vencidos y audita booking.expired por cada uno tras el commit', async () => {
      const { service, prisma, slots, logger } = buildService();
      const slot = slotAt(new Date(Date.now() + 2 * 60 * 60_000));
      openOwnAgenda(prisma, slots, [slot]);
      const tx = installTx(prisma, CREATED_ROW());
      tx.booking.updateManyAndReturn.mockResolvedValue([
        { id: 'hold-1', establishmentId: ESTABLISHMENT_ID, spaceId: SPACE_ID },
        { id: 'hold-2', establishmentId: ESTABLISHMENT_ID, spaceId: SPACE_ID },
      ]);

      await service.createForPlayer(USER_ID, requestFor(slot));

      const args = tx.booking.updateManyAndReturn.mock.calls[0][0] as {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
        select: Record<string, boolean>;
      };
      expect(args.where).toEqual({
        spaceId: SPACE_ID,
        status: BookingStatus.pending_payment,
        expiresAt: { lte: expect.any(Date) },
        startsAt: { lt: new Date(slot.endsAt) },
        endsAt: { gt: new Date(slot.startsAt) },
      });
      expect(args.data).toEqual({ status: BookingStatus.expired });
      expect(args.select).toEqual({
        id: true,
        establishmentId: true,
        spaceId: true,
      });
      for (const bookingId of ['hold-1', 'hold-2']) {
        expect(logger.raw.info).toHaveBeenCalledWith(
          expect.objectContaining({
            event: 'booking.expired',
            actorId: 'system',
            bookingId,
            establishmentId: ESTABLISHMENT_ID,
            spaceId: SPACE_ID,
            decision: 'allow',
          }),
          'booking.expired',
        );
      }
    });

    it('un alta revertida no audita expiraciones', async () => {
      const { service, prisma, slots, logger } = buildService();
      const slot = slotAt(new Date(Date.now() + 2 * 60 * 60_000));
      openOwnAgenda(prisma, slots, [slot]);
      const tx = installTx(prisma, CREATED_ROW());
      tx.booking.updateManyAndReturn.mockResolvedValue([
        { id: 'hold-1', establishmentId: ESTABLISHMENT_ID, spaceId: SPACE_ID },
      ]);
      tx.$executeRaw.mockRejectedValueOnce({ code: '23P01' });

      await expectAppError(
        service.createForPlayer(USER_ID, requestFor(slot)),
        409,
        'SLOT_TAKEN',
      );

      expect(
        logger.raw.info.mock.calls.some(
          ([fields]) => fields.event === 'booking.expired',
        ),
      ).toBe(false);
    });

    it('un bloqueo de fila agotado responde 409 BOOKING_BUSY y no 500', async () => {
      const { service, prisma, slots } = buildService();
      const slot = slotAt(new Date(Date.now() + 2 * 60 * 60_000));
      openOwnAgenda(prisma, slots, [slot]);
      const tx = installTx(prisma, CREATED_ROW());
      tx.booking.updateManyAndReturn.mockRejectedValue({
        code: 'P2010',
        meta: { code: '55P03' },
      });

      await expectAppError(
        service.createForPlayer(USER_ID, requestFor(slot)),
        409,
        'BOOKING_BUSY',
      );
    });
  });

  describe('cancelMine', () => {
    function cancellationHarness(row: Record<string, unknown>, count = 1) {
      const built = buildService();
      built.prisma.booking.findUnique.mockResolvedValue(row);
      built.prisma.establishment.findUnique.mockResolvedValue({ timezone: TZ });
      built.prisma.dayClose.findUnique.mockResolvedValue(null);
      built.permissions.resolve.mockResolvedValue(playerPrincipal);
      built.authorization.can.mockResolvedValue(true);
      const tx = {
        $queryRaw: jest.fn(),
        booking: {
          updateMany: jest.fn().mockResolvedValue({ count }),
          findUniqueOrThrow: jest
            .fn()
            .mockResolvedValue({ ...row, status: BookingStatus.cancelled }),
        },
      };
      built.prisma.$transaction.mockImplementation(
        async (callback: (client: typeof tx) => Promise<unknown>) =>
          callback(tx),
      );
      return { ...built, tx };
    }

    it('no libera el bloque de un partido al cancelar la reserva que lo ocupa', async () => {
      const row = bookingRow({
        status: BookingStatus.confirmed,
        matchSchedule: { id: 'block-1' },
      });
      const { service, prisma } = cancellationHarness(row);

      await expect(service.cancelMine(USER_ID, BOOKING_ID)).rejects.toMatchObject({
        code: 'BOOKING_LINKED_TO_MATCH',
        status: 409,
      });
      expect(prisma.booking.findUnique).toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('cancela una reserva confirmada futura y audita booking.cancelled', async () => {
      const row = bookingRow({ status: BookingStatus.confirmed });
      const { service, prisma, tx, logger, notifications, notices } =
        cancellationHarness(row);

      const result = await service.cancelMine(USER_ID, BOOKING_ID);

      expect(result.status).toBe(BookingStatus.cancelled);
      expect(prisma.booking.findUnique).toHaveBeenCalledWith({
        where: { id: BOOKING_ID },
        select: expect.objectContaining({
          id: true,
          playerId: true,
          status: true,
          startsAt: true,
        }),
      });
      expect(tx.booking.findUniqueOrThrow).toHaveBeenCalledWith({
        where: { id: BOOKING_ID },
        select: expect.objectContaining({ id: true, status: true }),
      });
      expect(tx.booking.updateMany).toHaveBeenCalledWith({
        where: {
          id: BOOKING_ID,
          playerId: USER_ID,
          status: {
            in: [BookingStatus.pending_payment, BookingStatus.confirmed],
          },
        },
        data: { status: BookingStatus.cancelled },
      });
      expect(logger.raw.info).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'booking.cancelled',
          actorId: USER_ID,
          bookingId: BOOKING_ID,
          status: BookingStatus.cancelled,
        }),
        'booking.cancelled',
      );
      expect(notifications.notifyCancelled).toHaveBeenCalledWith(BOOKING_ID);
      // El aviso se escribe con el cliente de la transacción, no después del
      // commit: una parada del proceso no puede dejar la cancelación sin aviso.
      expect(notices.createForStatusChange).toHaveBeenCalledWith(
        tx,
        BOOKING_ID,
        BookingStatus.cancelled,
      );
    });

    it('cancela un hold que todavía no venció', async () => {
      const row = bookingRow({
        status: BookingStatus.pending_payment,
        expiresAt: new Date(Date.now() + 5 * 60_000),
      });
      const { service } = cancellationHarness(row);

      const result = await service.cancelMine(USER_ID, BOOKING_ID);

      expect(result.status).toBe(BookingStatus.cancelled);
    });

    it('cancela un hold sin vencimiento registrado', async () => {
      const row = bookingRow({
        status: BookingStatus.pending_payment,
        expiresAt: null,
      });
      const { service } = cancellationHarness(row);

      const result = await service.cancelMine(USER_ID, BOOKING_ID);

      expect(result.status).toBe(BookingStatus.cancelled);
    });

    it.each([
      [
        'el hold vence exactamente ahora',
        {
          status: BookingStatus.pending_payment,
          startsAt: null,
          expiresAt: 'now',
        },
        'BOOKING_EXPIRED',
      ],
      [
        'la reserva comienza exactamente ahora',
        {
          status: BookingStatus.confirmed,
          startsAt: 'now',
          expiresAt: null,
        },
        'CANCELLATION_WINDOW_CLOSED',
      ],
    ])(
      'aplica el límite exacto cuando %s',
      async (_label, overrides, code) => {
        const now = new Date('2030-01-15T12:00:00.000Z');
        jest.useFakeTimers({ now });
        try {
          const row = bookingRow({
            ...overrides,
            startsAt:
              overrides.startsAt === 'now'
                ? new Date(now)
                : new Date(now.getTime() + 60 * 60_000),
            expiresAt:
              overrides.expiresAt === 'now' ? new Date(now) : null,
          });
          const { service, prisma } = cancellationHarness(row);

          await expectAppError(
            service.cancelMine(USER_ID, BOOKING_ID),
            409,
            code,
          );
          expect(prisma.$transaction).not.toHaveBeenCalled();
        } finally {
          jest.useRealTimers();
        }
      },
    );

    it('rechaza cancelar un hold vencido con 409 BOOKING_EXPIRED', async () => {
      const row = bookingRow({
        status: BookingStatus.pending_payment,
        expiresAt: new Date(Date.now() - 1_000),
      });
      const { service, prisma } = cancellationHarness(row);

      await expectAppError(
        service.cancelMine(USER_ID, BOOKING_ID),
        409,
        'BOOKING_EXPIRED',
      );

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it.each([
      BookingStatus.checked_in,
      BookingStatus.completed,
      BookingStatus.cancelled,
      BookingStatus.expired,
      BookingStatus.no_show,
    ])(
      'rechaza cancelar una reserva en %s con 409 INVALID_STATE',
      async (status) => {
        const { service, prisma } = cancellationHarness(
          bookingRow({ status }),
        );

        await expectAppError(
          service.cancelMine(USER_ID, BOOKING_ID),
          409,
          'INVALID_STATE',
        );

        expect(prisma.$transaction).not.toHaveBeenCalled();
      },
    );

    it('rechaza cancelar una reserva que ya comenzó con 409 CANCELLATION_WINDOW_CLOSED', async () => {
      const row = bookingRow({
        status: BookingStatus.confirmed,
        startsAt: new Date(Date.now() - 60_000),
      });
      const { service, prisma } = cancellationHarness(row);

      await expectAppError(
        service.cancelMine(USER_ID, BOOKING_ID),
        409,
        'CANCELLATION_WINDOW_CLOSED',
      );

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('bloquea la cancelación cuando el día local está cerrado', async () => {
      const row = bookingRow();
      const { service, prisma } = cancellationHarness(row);
      prisma.dayClose.findUnique.mockResolvedValue({ reopenedAt: null });

      await expectAppError(
        service.cancelMine(USER_ID, BOOKING_ID),
        409,
        'DAY_CLOSED',
      );

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('responde 409 INVALID_STATE si la reserva cambió antes del update', async () => {
      const row = bookingRow();
      const { service, logger, notifications } = cancellationHarness(row, 0);

      const error = await expectAppError(
        service.cancelMine(USER_ID, BOOKING_ID),
        409,
        'INVALID_STATE',
      );

      expect(error.message).toContain('cambió de estado');
      expect(logger.raw.info).not.toHaveBeenCalled();
      expect(notifications.notifyCancelled).not.toHaveBeenCalled();
    });

    it('oculta con 404 una reserva de otro jugador sin consultar el cierre', async () => {
      const { service, prisma, permissions, authorization } = buildService();
      prisma.booking.findUnique.mockResolvedValue(
        bookingRow({ playerId: OTHER_USER_ID }),
      );
      permissions.resolve.mockResolvedValue(playerPrincipal);
      authorization.can.mockResolvedValue(true);

      await expectAppError(
        service.cancelMine(USER_ID, BOOKING_ID),
        404,
        'BOOKING_NOT_FOUND',
      );

      expect(prisma.dayClose.findUnique).not.toHaveBeenCalled();
    });

    it('oculta con 404 cuando Cerbos niega la cancelación', async () => {
      const { service, prisma, permissions, authorization } = buildService();
      prisma.booking.findUnique.mockResolvedValue(bookingRow());
      permissions.resolve.mockResolvedValue(playerPrincipal);
      authorization.can.mockResolvedValue(false);

      await expectAppError(
        service.cancelMine(USER_ID, BOOKING_ID),
        404,
        'BOOKING_NOT_FOUND',
      );

      expect(prisma.dayClose.findUnique).not.toHaveBeenCalled();
    });

    it('responde 404 cuando la reserva no existe', async () => {
      const { service, prisma, permissions } = buildService();
      prisma.booking.findUnique.mockResolvedValue(null);

      await expectAppError(
        service.cancelMine(USER_ID, BOOKING_ID),
        404,
        'BOOKING_NOT_FOUND',
      );

      expect(permissions.resolve).not.toHaveBeenCalled();
    });

    it('responde 409 BOOKING_BUSY si otro checkout retiene la fila', async () => {
      const row = bookingRow({ status: BookingStatus.confirmed });
      const { service, logger, notifications, tx } = cancellationHarness(row);
      tx.booking.updateMany.mockRejectedValue({
        code: 'P2010',
        meta: { code: '55P03' },
      });

      await expectAppError(
        service.cancelMine(USER_ID, BOOKING_ID),
        409,
        'BOOKING_BUSY',
      );

      expect(logger.raw.info).not.toHaveBeenCalled();
      expect(notifications.notifyCancelled).not.toHaveBeenCalled();
    });
  });

  describe('createForTenant', () => {
    function tenantDto(slot: Slot) {
      return {
        spaceId: SPACE_ID,
        playerId: OTHER_USER_ID,
        paymentMethod: PaymentMethod.cash,
        startsAt: slot.startsAt,
        endsAt: slot.endsAt,
      };
    }

    function openTenantAgenda(slot: Slot) {
      const built = buildService();
      built.prisma.space.findFirst
        .mockResolvedValueOnce({
          id: SPACE_ID,
          establishmentId: ESTABLISHMENT_ID,
        })
        .mockResolvedValueOnce(activeSpace());
      built.prisma.user.findUnique.mockResolvedValue({
        status: UserStatus.active,
      });
      built.prisma.scheduleException.findFirst.mockResolvedValue(null);
      built.prisma.dayClose.findUnique.mockResolvedValue(null);
      built.prisma.booking.findMany.mockResolvedValue([]);
      built.slots.generate.mockReturnValue([slot]);
      return built;
    }

    it('crea la reserva a nombre del jugador indicado y avisa al establecimiento', async () => {
      const slot = slotAt(new Date(Date.now() + 2 * 60 * 60_000));
      const built = openTenantAgenda(slot);
      const tx = installTx(
        built.prisma,
        bookingRow({
          playerId: OTHER_USER_ID,
          createdByUserId: USER_ID,
          startsAt: new Date(slot.startsAt),
          endsAt: new Date(slot.endsAt),
        }),
      );

      const result = await built.service.createForTenant(
        USER_ID,
        ESTABLISHMENT_ID,
        tenantDto(slot),
      );

      expect(result.replay).toBe(false);
      expect(result.booking.playerId).toBe(OTHER_USER_ID);
      expect(result.booking.createdByUserId).toBe(USER_ID);
      const values = insertValues(tx);
      expect(values).toContain(OTHER_USER_ID);
      expect(values).toContain(USER_ID);
      expect(built.notifications.notifyCreated).toHaveBeenCalledWith(
        BOOKING_ID,
      );
      expect(built.notices.createForBooking).toHaveBeenCalledWith(BOOKING_ID);
      expect(built.prisma.space.findFirst).toHaveBeenNthCalledWith(1, {
        where: { id: SPACE_ID, establishmentId: ESTABLISHMENT_ID },
        select: { id: true, establishmentId: true },
      });
      // The slot resolver keeps the tenant scope of the path.
      expect(built.prisma.space.findFirst).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          where: { id: SPACE_ID, establishmentId: ESTABLISHMENT_ID },
        }),
      );
      // Without an idempotency key there is no replay lookup.
      expect(built.prisma.booking.findFirst).not.toHaveBeenCalled();
    });

    it('no deja que el staff reserve en una cancha de otro tenant', async () => {
      const slot = slotAt(new Date(Date.now() + 2 * 60 * 60_000));
      const built = openTenantAgenda(slot);
      built.prisma.space.findFirst.mockReset();
      built.prisma.space.findFirst.mockResolvedValue(null);

      await expectAppError(
        built.service.createForTenant(
          USER_ID,
          ESTABLISHMENT_ID,
          tenantDto(slot),
        ),
        404,
        'SPACE_NOT_FOUND',
      );

      expect(built.prisma.user.findUnique).not.toHaveBeenCalled();
      expect(built.slots.generate).not.toHaveBeenCalled();
    });

    it('repite el alta por staff con la misma clave e idempotencia', async () => {
      const key = 'tenant-create-0001';
      const slot = slotAt(new Date(Date.now() + 2 * 60 * 60_000));
      const built = openTenantAgenda(slot);
      const hash = computeBookingRequestHash({
        establishmentId: ESTABLISHMENT_ID,
        spaceId: SPACE_ID,
        playerId: OTHER_USER_ID,
        startsAt: slot.startsAt,
        endsAt: slot.endsAt,
        paymentMethod: PaymentMethod.cash,
      });
      built.prisma.booking.findFirst.mockResolvedValue(
        bookingRow({
          idempotencyKey: key,
          requestHash: hash,
          playerId: OTHER_USER_ID,
          createdByUserId: USER_ID,
        }),
      );
      const tx = installTx(built.prisma, CREATED_ROW());

      const result = await built.service.createForTenant(
        USER_ID,
        ESTABLISHMENT_ID,
        tenantDto(slot),
        key,
      );

      expect(result.replay).toBe(true);
      expect(tx.$executeRaw).not.toHaveBeenCalled();
      expect(built.prisma.booking.findFirst).toHaveBeenCalledWith({
        where: { createdByUserId: USER_ID, idempotencyKey: key },
        select: expect.any(Object),
      });
      expect(built.notifications.notifyCreated).not.toHaveBeenCalled();
      expect(built.notices.createForBooking).not.toHaveBeenCalled();
    });

    it('rechaza reutilizar la clave con otra solicitud', async () => {
      const key = 'tenant-create-0002';
      const slot = slotAt(new Date(Date.now() + 2 * 60 * 60_000));
      const built = openTenantAgenda(slot);
      built.prisma.booking.findFirst.mockResolvedValue(
        bookingRow({
          idempotencyKey: key,
          requestHash: 'hash-de-otra-solicitud',
          playerId: OTHER_USER_ID,
          createdByUserId: USER_ID,
        }),
      );

      await expectAppError(
        built.service.createForTenant(
          USER_ID,
          ESTABLISHMENT_ID,
          tenantDto(slot),
          key,
        ),
        409,
        'IDEMPOTENCY_KEY_REUSED',
      );

      expect(built.prisma.$transaction).not.toHaveBeenCalled();
    });

    it('responde su propia reserva cuando el código se reclama antes de la lectura previa', async () => {
      const key = 'tenant-discount-preinsert';
      const slot = slotAt(new Date(Date.now() + 2 * 60 * 60_000));
      const built = openTenantAgenda(slot);
      const hash = computeBookingRequestHash({
        establishmentId: ESTABLISHMENT_ID,
        spaceId: SPACE_ID,
        playerId: OTHER_USER_ID,
        startsAt: slot.startsAt,
        endsAt: slot.endsAt,
        paymentMethod: PaymentMethod.cash,
        discountCode: 'VERANO10',
      });
      // La petición idéntica del mismo actor (mismo staff, misma clave) termina
      // justo después del `replayOf` inicial y deja el código reclamado.
      built.discountCodes.resolveForBooking.mockRejectedValue(
        new AppError(
          422,
          'DISCOUNT_CODE_NOT_APPLICABLE',
          'El código no está disponible.',
        ),
      );
      built.prisma.booking.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(
          bookingRow({
            id: BOOKING_ID,
            idempotencyKey: key,
            requestHash: hash,
            playerId: OTHER_USER_ID,
            createdByUserId: USER_ID,
            totalMinor: 90_000n,
            discountCode: 'VERANO10',
            discountPercent: 10,
            discountMinor: 10_000n,
          }),
        );

      const result = await built.service.createForTenant(
        USER_ID,
        ESTABLISHMENT_ID,
        { ...tenantDto(slot), discountCode: 'verano10' },
        key,
      );

      expect(result.replay).toBe(true);
      expect(result.booking.id).toBe(BOOKING_ID);
      expect(built.prisma.$transaction).not.toHaveBeenCalled();
      expect(built.discountCodes.claimForBooking).not.toHaveBeenCalled();
      expect(built.notifications.notifyCreated).not.toHaveBeenCalled();
    });

    it('mantiene el conflicto del código cuando lo reclamó otra petición', async () => {
      const key = 'tenant-discount-third-party';
      const slot = slotAt(new Date(Date.now() + 2 * 60 * 60_000));
      const built = openTenantAgenda(slot);
      built.discountCodes.resolveForBooking.mockRejectedValue(
        new AppError(
          422,
          'DISCOUNT_CODE_NOT_APPLICABLE',
          'El código no está disponible.',
        ),
      );
      built.prisma.booking.findFirst.mockResolvedValue(null);

      await expectAppError(
        built.service.createForTenant(
          USER_ID,
          ESTABLISHMENT_ID,
          { ...tenantDto(slot), discountCode: 'verano10' },
          key,
        ),
        422,
        'DISCOUNT_CODE_NOT_APPLICABLE',
      );

      expect(built.prisma.$transaction).not.toHaveBeenCalled();
      expect(built.notifications.notifyCreated).not.toHaveBeenCalled();
    });
  });
});

describe('BookingsService — listados con filtros', () => {
  const TZ = TIMEZONE;
  const OTHER_SPACE_ID = OTHER_ESTABLISHMENT_ID;

  function allowPlan(authorization: { plan: jest.Mock }): void {
    authorization.plan.mockResolvedValue({ kind: PLAN_KIND.ALWAYS_ALLOWED });
  }

  it('lista /me con el plan, el dueño y el orden por fecha sin filtros', async () => {
    const { service, prisma, permissions, authorization } = buildService();
    allowPlan(authorization);
    permissions.resolve.mockResolvedValue(playerPrincipal);
    prisma.booking.findMany.mockResolvedValue([bookingRow()]);

    const page = await service.listMine(USER_ID, {});

    expect(prisma.booking.findMany).toHaveBeenCalledWith({
      where: { AND: [{}, { playerId: USER_ID }] },
      select: expect.objectContaining({
        id: true,
        playerId: true,
        startsAt: true,
        status: true,
        totalMinor: true,
      }),
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
      take: 51,
    });
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toEqual(
      expect.objectContaining({ id: BOOKING_ID, playerId: USER_ID }),
    );
  });

  it('lista /me aplicando playerId, estado y cancha en ese orden', async () => {
    const { service, prisma, permissions, authorization } = buildService();
    allowPlan(authorization);
    permissions.resolve.mockResolvedValue(playerPrincipal);
    prisma.booking.findMany.mockResolvedValue([]);

    await service.listMine(USER_ID, {
      playerId: USER_ID,
      status: BookingStatus.confirmed,
      spaceId: OTHER_SPACE_ID,
    });

    expect(prisma.booking.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            {},
            { playerId: USER_ID },
            { playerId: USER_ID },
            { status: BookingStatus.confirmed },
            { spaceId: OTHER_SPACE_ID },
          ],
        },
      }),
    );
  });

  it('no consulta nada cuando Cerbos niega el listado propio', async () => {
    const { service, prisma, permissions, authorization } = buildService();
    authorization.plan.mockResolvedValue({ kind: PLAN_KIND.ALWAYS_DENIED });
    permissions.resolve.mockResolvedValue(playerPrincipal);

    const page = await service.listMine(USER_ID, {});

    expect(page).toEqual({
      items: [],
      nextCursor: null,
      hasMore: false,
    });
    expect(prisma.booking.findMany).not.toHaveBeenCalled();
  });

  it('lista el tenant con establecimiento, filtros y el día local pedido', async () => {
    const { service, prisma, permissions, authorization } = buildService();
    allowPlan(authorization);
    permissions.resolve.mockResolvedValue(playerPrincipal);
    prisma.establishment.findUnique.mockResolvedValue({
      timezone: TZ,
      currency: CURRENCY,
    });
    prisma.booking.findMany.mockResolvedValue([]);

    await service.listTenant(USER_ID, ESTABLISHMENT_ID, {
      date: '2030-01-15',
      playerId: USER_ID,
      status: BookingStatus.checked_in,
      spaceId: OTHER_SPACE_ID,
    });

    expect(prisma.booking.findMany).toHaveBeenCalledWith({
      where: {
        AND: [
          {},
          { establishmentId: ESTABLISHMENT_ID },
          {
            startsAt: {
              gte: wallClockToUtc('2030-01-15', 0, TZ).instant,
              lt: wallClockToUtc('2030-01-16', 0, TZ).instant,
            },
          },
          { playerId: USER_ID },
          { status: BookingStatus.checked_in },
          { spaceId: OTHER_SPACE_ID },
        ],
      },
      select: expect.objectContaining({ id: true, establishmentId: true }),
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
      take: 51,
    });
  });

  it('no consulta nada cuando Cerbos niega el listado del tenant', async () => {
    const { service, prisma, permissions, authorization } = buildService();
    authorization.plan.mockResolvedValue({ kind: PLAN_KIND.ALWAYS_DENIED });
    permissions.resolve.mockResolvedValue(playerPrincipal);

    const rows = await service.listTenant(USER_ID, ESTABLISHMENT_ID, {});

    expect(rows).toEqual({ items: [], nextCursor: null, hasMore: false });
    expect(prisma.booking.findMany).not.toHaveBeenCalled();
  });
});

describe('BookingsService — contacto del jugador (SP)', () => {
  function allowPlan(authorization: { plan: jest.Mock }): void {
    authorization.plan.mockResolvedValue({ kind: PLAN_KIND.ALWAYS_ALLOWED });
  }

  function spBookingContactRow(overrides: Record<string, unknown> = {}) {
    const base = bookingRow(overrides);
    return {
      id: base.id,
      public_code: base.publicCode,
      establishment_id: base.establishmentId,
      space_id: base.spaceId,
      player_id: base.playerId,
      created_by_user_id: base.createdByUserId,
      starts_at: base.startsAt,
      ends_at: base.endsAt,
      status: base.status,
      payment_method: base.paymentMethod,
      total_minor: base.totalMinor,
      currency: base.currency,
      expires_at: base.expiresAt,
      last_payment_reminder_at: null,
      last_payment_link_email_at: null,
      created_at: base.createdAt,
      updated_at: base.updatedAt,
      player_email: CUSTOMER_EMAIL,
      player_phone: ' 3001234567 ',
      ...overrides,
    };
  }

  it('getWithPlayerContact mapea la fila del SP con correo y teléfono recortado', async () => {
    const { service, prisma, permissions, authorization } = buildService();
    allowPlan(authorization);
    permissions.resolve.mockResolvedValue(playerPrincipal);
    prisma.$queryRaw.mockResolvedValue([spBookingContactRow()]);
    prisma.booking.findFirst.mockResolvedValue({ id: BOOKING_ID });

    const result = await service.getWithPlayerContact(
      USER_ID,
      ESTABLISHMENT_ID,
      BOOKING_ID,
    );

    expect(prisma.$queryRaw).toHaveBeenCalled();
    expect(result.playerEmail).toBe(CUSTOMER_EMAIL);
    expect(result.playerPhone).toBe(PLAYER_PHONE_NATIONAL);
    expect(result.publicCode).toBe('BK0123456789ABCDEF0123');
    expect(result.totalMinor).toBe('25000');
  });

  it('getWithPlayerContact deja playerPhone en null sin celular', async () => {
    const { service, prisma, permissions, authorization } = buildService();
    allowPlan(authorization);
    permissions.resolve.mockResolvedValue(playerPrincipal);
    prisma.$queryRaw.mockResolvedValue([
      spBookingContactRow({ player_phone: null }),
    ]);
    prisma.booking.findFirst.mockResolvedValue({ id: BOOKING_ID });

    const result = await service.getWithPlayerContact(
      USER_ID,
      ESTABLISHMENT_ID,
      BOOKING_ID,
    );
    expect(result.playerPhone).toBeNull();
  });

  it('getWithPlayerContact responde 404 si el SP no devuelve filas', async () => {
    const { service, prisma, permissions, authorization } = buildService();
    allowPlan(authorization);
    permissions.resolve.mockResolvedValue(playerPrincipal);
    prisma.$queryRaw.mockResolvedValue([]);

    await expectAppError(
      service.getWithPlayerContact(USER_ID, ESTABLISHMENT_ID, BOOKING_ID),
      404,
      'BOOKING_NOT_FOUND',
    );
    expect(prisma.booking.findFirst).not.toHaveBeenCalled();
  });

  it('getWithPlayerContact responde 404 si Cerbos niega el plan', async () => {
    const { service, prisma, authorization } = buildService();
    authorization.plan.mockResolvedValue({ kind: PLAN_KIND.ALWAYS_DENIED });

    await expectAppError(
      service.getWithPlayerContact(USER_ID, ESTABLISHMENT_ID, BOOKING_ID),
      404,
      'BOOKING_NOT_FOUND',
    );
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('getWithPlayerContact responde 404 si Cerbos oculta la reserva tras el SP', async () => {
    const { service, prisma, permissions, authorization } = buildService();
    allowPlan(authorization);
    permissions.resolve.mockResolvedValue(playerPrincipal);
    prisma.$queryRaw.mockResolvedValue([spBookingContactRow()]);
    prisma.booking.findFirst.mockResolvedValue(null);

    await expectAppError(
      service.getWithPlayerContact(USER_ID, ESTABLISHMENT_ID, BOOKING_ID),
      404,
      'BOOKING_NOT_FOUND',
    );
  });
});

describe('BookingsService — recordatorio push de cobro', () => {
  const EST = ESTABLISHMENT_ID;

  it('reclama cooldown solo tras renderizar y revierte si falla el handoff', async () => {
    const { service, prisma, notifications } = buildService();
    const now = new Date('2026-12-01T12:00:00.000Z');
    jest.useFakeTimers().setSystemTime(now);
    const previous = new Date('2026-11-01T12:00:00.000Z');

    prisma.booking.findFirst.mockResolvedValue({
      id: BOOKING_ID,
      publicCode: 'BK-RM',
      status: BookingStatus.pending_payment,
      paymentMethod: PaymentMethod.card,
      lastPaymentReminderAt: previous,
      expiresAt: null,
      startsAt: new Date('2026-12-10T15:00:00.000Z'),
      totalMinor: 50_000n,
      currency: CURRENCY,
      space: { name: COURT_NAME },
      establishment: {
        name: SHORT_VENUE_NAME,
        timezone: TIMEZONE,
        paymentReminderMessageTemplate: null,
      },
    });
    prisma.booking.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 });
    notifications.notifyPaymentReminder.mockRejectedValue(
      new Error('handoff failed'),
    );

    await expectAppError(
      service.sendPaymentReminder(USER_ID, EST, BOOKING_ID, {}),
      503,
      'PAYMENT_REMINDER_DELIVERY_FAILED',
    );

    expect(prisma.booking.updateMany).toHaveBeenCalledWith({
      where: { id: BOOKING_ID, establishmentId: EST, lastPaymentReminderAt: now },
      data: { lastPaymentReminderAt: previous },
    });
    jest.useRealTimers();
  });

  it('rechaza recordatorio si no encuentra la reserva', async () => {
    const { service, prisma } = buildService();
    prisma.booking.findFirst.mockResolvedValue(null);

    await expectAppError(
      service.sendPaymentReminder(USER_ID, EST, BOOKING_ID, {}),
      404,
      'BOOKING_NOT_FOUND',
    );
  });

  it('rechaza recordatorio fuera de estado tarjeta pendiente', async () => {
    const { service, prisma } = buildService();
    prisma.booking.findFirst.mockResolvedValue({
      id: BOOKING_ID,
      publicCode: 'BK-RM',
      status: BookingStatus.confirmed,
      paymentMethod: PaymentMethod.cash,
      lastPaymentReminderAt: null,
      expiresAt: null,
      startsAt: new Date(),
      totalMinor: 1n,
      currency: CURRENCY,
      space: { name: 'A' },
      establishment: { name: 'S', timezone: 'UTC', paymentReminderMessageTemplate: null },
    });

    await expectAppError(
      service.sendPaymentReminder(USER_ID, EST, BOOKING_ID, {}),
      409,
      'INVALID_BOOKING_STATE',
    );
  });

  it('rechaza recordatorio concurrente tras perder el claim', async () => {
    const { service, prisma } = buildService();
    const now = new Date('2026-12-01T12:00:00.000Z');
    jest.useFakeTimers().setSystemTime(now);
    const last = new Date('2026-12-01T11:30:00.000Z');

    prisma.booking.findFirst.mockResolvedValue({
      id: BOOKING_ID,
      publicCode: 'BK-RM',
      status: BookingStatus.pending_payment,
      paymentMethod: PaymentMethod.card,
      lastPaymentReminderAt: null,
      expiresAt: null,
      startsAt: new Date(),
      totalMinor: 1n,
      currency: CURRENCY,
      space: { name: 'A' },
      establishment: { name: 'S', timezone: 'UTC', paymentReminderMessageTemplate: null },
    });
    prisma.booking.updateMany.mockResolvedValue({ count: 0 });
    prisma.booking.findUnique.mockResolvedValue({ lastPaymentReminderAt: last });

    await expectAppError(
      service.sendPaymentReminder(USER_ID, EST, BOOKING_ID, {}),
      409,
      'PAYMENT_REMINDER_COOLDOWN',
    );
    jest.useRealTimers();
  });

  it('rechaza mensaje de recordatorio demasiado largo', async () => {
    const { service, prisma } = buildService();
    prisma.booking.findFirst.mockResolvedValue({
      id: BOOKING_ID,
      publicCode: 'BK-RM',
      status: BookingStatus.pending_payment,
      paymentMethod: PaymentMethod.card,
      lastPaymentReminderAt: null,
      expiresAt: null,
      startsAt: new Date(),
      totalMinor: 1n,
      currency: CURRENCY,
      space: { name: 'A' },
      establishment: { name: 'S', timezone: 'UTC', paymentReminderMessageTemplate: null },
    });

    await expectAppError(
      service.sendPaymentReminder(USER_ID, EST, BOOKING_ID, {
        message: 'x'.repeat(501),
      }),
      400,
      'VALIDATION_ERROR',
    );
    expect(prisma.booking.updateMany).not.toHaveBeenCalled();
  });

  it('rechaza recordatorio en cooldown antes del claim', async () => {
    const { service, prisma } = buildService();
    const now = new Date('2026-12-01T12:00:00.000Z');
    jest.useFakeTimers().setSystemTime(now);
    const sentRecently = new Date('2026-12-01T10:00:00.000Z');

    prisma.booking.findFirst.mockResolvedValue({
      id: BOOKING_ID,
      publicCode: 'BK-RM',
      status: BookingStatus.pending_payment,
      paymentMethod: PaymentMethod.card,
      lastPaymentReminderAt: sentRecently,
      expiresAt: null,
      startsAt: new Date(),
      totalMinor: 1n,
      currency: CURRENCY,
      space: { name: 'A' },
      establishment: { name: 'S', timezone: 'UTC', paymentReminderMessageTemplate: null },
    });

    await expectAppError(
      service.sendPaymentReminder(USER_ID, EST, BOOKING_ID, {}),
      409,
      'PAYMENT_REMINDER_COOLDOWN',
    );
    expect(prisma.booking.updateMany).not.toHaveBeenCalled();
    jest.useRealTimers();
  });

  it('responde sentAt cuando el handoff tiene éxito', async () => {
    const { service, prisma, notifications } = buildService();
    const now = new Date('2026-12-01T12:00:00.000Z');
    jest.useFakeTimers().setSystemTime(now);

    prisma.booking.findFirst.mockResolvedValue({
      id: BOOKING_ID,
      publicCode: 'BK-RM',
      status: BookingStatus.pending_payment,
      paymentMethod: PaymentMethod.card,
      lastPaymentReminderAt: null,
      expiresAt: null,
      startsAt: new Date('2026-12-10T15:00:00.000Z'),
      totalMinor: 50_000n,
      currency: CURRENCY,
      space: { name: COURT_NAME },
      establishment: {
        name: SHORT_VENUE_NAME,
        timezone: TIMEZONE,
        paymentReminderMessageTemplate: null,
      },
    });
    prisma.booking.updateMany.mockResolvedValue({ count: 1 });

    const result = await service.sendPaymentReminder(USER_ID, EST, BOOKING_ID, {});

    expect(notifications.notifyPaymentReminder).toHaveBeenCalledWith(
      EST,
      BOOKING_ID,
      expect.stringContaining('BK-RM'),
    );
    expect(result.sentAt).toBe(now.toISOString());
    jest.useRealTimers();
  });
});

describe('BookingsService — reenvío correo enlace de pago', () => {
  it('envía el correo y actualiza el cooldown cuando la reserva es tarjeta pendiente', async () => {
    const { service, prisma, notifications } = buildService();
    const now = new Date('2026-12-01T12:00:00.000Z');
    jest.useFakeTimers().setSystemTime(now);

    prisma.booking.findFirst.mockResolvedValue({
      id: BOOKING_ID,
      publicCode: 'BK-CARD-1',
      status: BookingStatus.pending_payment,
      paymentMethod: PaymentMethod.card,
      lastPaymentLinkEmailAt: null,
      expiresAt: null,
      player: { email: CUSTOMER_EMAIL },
    });
    prisma.booking.updateMany.mockResolvedValue({ count: 1 });

    const result = await service.sendPaymentLinkEmail(
      USER_ID,
      ESTABLISHMENT_ID,
      BOOKING_ID,
    );

    expect(notifications.deliverPaymentLinkEmail).toHaveBeenCalledWith(
      BOOKING_ID,
    );
    expect(result.sentToEmail).toBe(CUSTOMER_EMAIL);
    expect(result.bookingId).toBe(BOOKING_ID);
    jest.useRealTimers();
  });

  it('rechaza reenvío en cooldown previo al claim', async () => {
    const { service, prisma, notifications } = buildService();
    const now = new Date('2026-12-01T12:00:00.000Z');
    jest.useFakeTimers().setSystemTime(now);
    const sentRecently = new Date('2026-12-01T10:30:00.000Z');

    prisma.booking.findFirst.mockResolvedValue({
      id: BOOKING_ID,
      publicCode: 'BK-CARD',
      status: BookingStatus.pending_payment,
      paymentMethod: PaymentMethod.card,
      lastPaymentLinkEmailAt: sentRecently,
      expiresAt: null,
      player: { email: TEST_PLAYER_EMAIL },
    });

    const err = await expectAppError(
      service.sendPaymentLinkEmail(USER_ID, ESTABLISHMENT_ID, BOOKING_ID),
      409,
      'PAYMENT_LINK_EMAIL_COOLDOWN',
    );
    expect((err as AppError).details).toEqual(
      expect.objectContaining({ nextAllowedAt: expect.any(String) }),
    );
    expect(prisma.booking.updateMany).not.toHaveBeenCalled();
    expect(notifications.deliverPaymentLinkEmail).not.toHaveBeenCalled();
    jest.useRealTimers();
  });

  it('revierte lastPaymentLinkEmailAt si falla el correo', async () => {
    const { service, prisma, notifications } = buildService();
    const now = new Date('2026-12-01T12:00:00.000Z');
    jest.useFakeTimers().setSystemTime(now);
    const previous = new Date('2026-11-01T12:00:00.000Z');

    prisma.booking.findFirst.mockResolvedValue({
      id: BOOKING_ID,
      publicCode: 'BK-CARD',
      status: BookingStatus.pending_payment,
      paymentMethod: PaymentMethod.card,
      lastPaymentLinkEmailAt: previous,
      expiresAt: null,
      player: { email: TEST_PLAYER_EMAIL },
    });
    prisma.booking.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 });
    notifications.deliverPaymentLinkEmail.mockRejectedValue(new Error('smtp down'));

    await expectAppError(
      service.sendPaymentLinkEmail(USER_ID, ESTABLISHMENT_ID, BOOKING_ID),
      503,
      'EMAIL_DELIVERY_FAILED',
    );
    expect(prisma.booking.updateMany).toHaveBeenLastCalledWith({
      where: {
        id: BOOKING_ID,
        establishmentId: ESTABLISHMENT_ID,
        lastPaymentLinkEmailAt: now,
      },
      data: { lastPaymentLinkEmailAt: previous },
    });
    jest.useRealTimers();
  });

  it('rechaza reenvío si no encuentra la reserva', async () => {
    const { service, prisma } = buildService();
    prisma.booking.findFirst.mockResolvedValue(null);

    await expectAppError(
      service.sendPaymentLinkEmail(USER_ID, ESTABLISHMENT_ID, BOOKING_ID),
      404,
      'BOOKING_NOT_FOUND',
    );
  });

  it('rechaza reenvío concurrente tras perder el claim', async () => {
    const { service, prisma } = buildService();
    const now = new Date('2026-12-01T12:00:00.000Z');
    jest.useFakeTimers().setSystemTime(now);
    const last = new Date('2026-12-01T11:00:00.000Z');

    prisma.booking.findFirst.mockResolvedValue({
      id: BOOKING_ID,
      publicCode: 'BK-CARD',
      status: BookingStatus.pending_payment,
      paymentMethod: PaymentMethod.card,
      lastPaymentLinkEmailAt: null,
      expiresAt: null,
      player: { email: TEST_PLAYER_EMAIL },
    });
    prisma.booking.updateMany.mockResolvedValue({ count: 0 });
    prisma.booking.findUnique.mockResolvedValue({ lastPaymentLinkEmailAt: last });

    await expectAppError(
      service.sendPaymentLinkEmail(USER_ID, ESTABLISHMENT_ID, BOOKING_ID),
      409,
      'PAYMENT_LINK_EMAIL_COOLDOWN',
    );
    jest.useRealTimers();
  });

  it('rechaza reenvío si la reserva no es tarjeta pendiente', async () => {
    const { service, prisma, notifications } = buildService();
    prisma.booking.findFirst.mockResolvedValue({
      id: BOOKING_ID,
      publicCode: 'BK-CASH',
      status: BookingStatus.confirmed,
      paymentMethod: PaymentMethod.cash,
      lastPaymentLinkEmailAt: null,
      expiresAt: null,
      player: { email: CUSTOMER_EMAIL },
    });

    await expectAppError(
      service.sendPaymentLinkEmail(USER_ID, ESTABLISHMENT_ID, BOOKING_ID),
      409,
      'INVALID_BOOKING_STATE',
    );
    expect(notifications.deliverPaymentLinkEmail).not.toHaveBeenCalled();
  });
});

describe('CU-17tj301jmkr — reserva con código de descuento', () => {
  function slot(priceMinor = '100000') {
    const startsAt = new Date(Date.now() + 2 * 60 * 60_000);
    return {
      startsAt: startsAt.toISOString(),
      endsAt: new Date(startsAt.getTime() + 60 * 60_000).toISOString(),
      priceMinor,
      currency: CURRENCY,
      available: true as const,
    };
  }

  function openAgenda(prisma: PrismaMock): void {
    prisma.space.findUnique.mockResolvedValue({
      id: SPACE_ID,
      establishmentId: ESTABLISHMENT_ID,
    });
    prisma.space.findFirst.mockResolvedValue(
      bookableSpace(EstablishmentStatus.active),
    );
    prisma.scheduleException.findFirst.mockResolvedValue(null);
    prisma.dayClose.findUnique.mockResolvedValue(null);
  }

  function installInsertTransaction(
    prisma: PrismaMock,
    row: Record<string, unknown>,
  ): { $executeRaw: jest.Mock; $queryRaw: jest.Mock } {
    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRaw: jest.fn().mockResolvedValue([{ transfer_key: 'llave' }]),
      booking: {
        updateManyAndReturn: jest.fn().mockResolvedValue([]),
        findUniqueOrThrow: jest.fn().mockResolvedValue(row),
      },
    };
    prisma.$transaction.mockImplementation(
      async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
    );
    return tx;
  }

  it('100000 con 10 % guarda código, descuento y total final 90000', async () => {
    const { service, prisma, slots, discountCodes } = buildService();
    const requested = slot('100000');
    openAgenda(prisma);
    slots.generate.mockReturnValue([requested]);
    discountCodes.resolveForBooking.mockResolvedValue({
      id: OWNER_ID,
      code: 'VERANO10',
      percentage: 10,
      amounts: { baseMinor: 100_000n, discountMinor: 10_000n, totalMinor: 90_000n },
    });
    const tx = installInsertTransaction(
      prisma,
      bookingRow({
        startsAt: new Date(requested.startsAt),
        endsAt: new Date(requested.endsAt),
        totalMinor: 90_000n,
        discountCode: 'VERANO10',
        discountPercent: 10,
        discountMinor: 10_000n,
      }),
    );

    const result = await service.createForPlayer(USER_ID, {
      spaceId: SPACE_ID,
      paymentMethod: PaymentMethod.cash,
      startsAt: requested.startsAt,
      endsAt: requested.endsAt,
      discountCode: 'verano10',
    });

    // El código se validó contra la sede y la tarifa que fijó el servidor.
    expect(discountCodes.resolveForBooking).toHaveBeenCalledWith(
      ESTABLISHMENT_ID,
      'verano10',
      100_000n,
    );

    // El INSERT guarda el total final, el porcentaje y el monto descontado.
    const insertValues = tx.$executeRaw.mock.calls[0].slice(1);
    expect(insertValues).toContain(90_000n);
    expect(insertValues).toContain(10_000n);
    expect(insertValues).toContain('VERANO10');
    expect(insertValues).toContain(10);

    // El reclamo ocurre dentro de la misma transacción del alta, sobre el id
    // que se acaba de insertar (generado por el servicio).
    expect(discountCodes.claimForBooking).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        establishmentId: ESTABLISHMENT_ID,
        bookingId: expect.any(String),
        percentage: 10,
      }),
    );
    const [, claim] = (discountCodes.claimForBooking as jest.Mock).mock.calls[0];
    expect(claim.bookingId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );

    expect(result.replay).toBe(false);
    expect(result.booking.totalMinor).toBe('90000');
    expect(result.booking.discountMinor).toBe('10000');
    expect(result.booking.discountCode).toBe('VERANO10');
  });

  it('un código inválido o vencido no crea la reserva ni descuenta', async () => {
    const { service, prisma, slots, discountCodes, notifications, notices } =
      buildService();
    const requested = slot();
    openAgenda(prisma);
    slots.generate.mockReturnValue([requested]);
    discountCodes.resolveForBooking.mockRejectedValue(
      new AppError(
        422,
        'DISCOUNT_CODE_NOT_APPLICABLE',
        'El código no está disponible.',
      ),
    );
    prisma.$transaction.mockImplementation(() => {
      throw new Error('la transacción no debe abrirse sin código válido');
    });

    await expectAppError(
      service.createForPlayer(USER_ID, {
        spaceId: SPACE_ID,
        paymentMethod: PaymentMethod.cash,
        startsAt: requested.startsAt,
        endsAt: requested.endsAt,
        discountCode: 'VENCIDO',
      }),
      422,
      'DISCOUNT_CODE_NOT_APPLICABLE',
    );

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(notifications.notifyCreated).not.toHaveBeenCalled();
    expect(notices.createForBooking).not.toHaveBeenCalled();
  });

  it('si pierde el reclamo atómico revierte la reserva y no notifica', async () => {
    const { service, prisma, slots, discountCodes, notifications, notices } =
      buildService();
    const requested = slot();
    openAgenda(prisma);
    slots.generate.mockReturnValue([requested]);
    discountCodes.resolveForBooking.mockResolvedValue({
      id: OWNER_ID,
      code: 'VERANO10',
      percentage: 10,
      amounts: { baseMinor: 100_000n, discountMinor: 10_000n, totalMinor: 90_000n },
    });
    discountCodes.claimForBooking.mockRejectedValue(
      new AppError(
        422,
        'DISCOUNT_CODE_NOT_APPLICABLE',
        'El código no está disponible.',
      ),
    );
    prisma.$transaction.mockImplementation(
      async (callback: (client: unknown) => Promise<unknown>) =>
        callback({
          $executeRaw: jest.fn().mockResolvedValue(1),
          $queryRaw: jest.fn().mockResolvedValue([{ transfer_key: 'llave' }]),
          booking: {
            updateManyAndReturn: jest.fn().mockResolvedValue([]),
            findUniqueOrThrow: jest.fn(),
          },
        }),
    );

    await expectAppError(
      service.createForPlayer(USER_ID, {
        spaceId: SPACE_ID,
        paymentMethod: PaymentMethod.cash,
        startsAt: requested.startsAt,
        endsAt: requested.endsAt,
        discountCode: 'VERANO10',
      }),
      422,
      'DISCOUNT_CODE_NOT_APPLICABLE',
    );

    // La transacción falló: la reserva insertada se revierte con ella y no se
    // dispara ni el correo ni el aviso interno.
    expect(notifications.notifyCreated).not.toHaveBeenCalled();
    expect(notices.createForBooking).not.toHaveBeenCalled();
  });

  it('rechaza una reserva con tarjeta de total cero antes de reclamar el código', async () => {
    const { service, prisma, slots, discountCodes } = buildService();
    const requested = slot('100000');
    openAgenda(prisma);
    slots.generate.mockReturnValue([requested]);
    discountCodes.resolveForBooking.mockResolvedValue({
      id: OWNER_ID,
      code: 'GRATIS',
      percentage: 100,
      amounts: {
        baseMinor: 100_000n,
        discountMinor: 100_000n,
        totalMinor: 0n,
      },
    });
    prisma.$transaction.mockImplementation(() => {
      throw new Error('la transacción no debe abrirse con total cero');
    });

    await expectAppError(
      service.createForPlayer(USER_ID, {
        spaceId: SPACE_ID,
        paymentMethod: PaymentMethod.card,
        startsAt: requested.startsAt,
        endsAt: requested.endsAt,
        discountCode: 'GRATIS',
      }),
      422,
      'CARD_PAYMENT_TOTAL_REQUIRED',
    );

    // El código sigue libre: no se abrió la transacción ni se reclamó.
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(discountCodes.claimForBooking).not.toHaveBeenCalled();
  });

  it('un reintento que pierde el reclamo responde la reserva ya creada por el mismo actor', async () => {
    const { service, prisma, slots, discountCodes, notifications } = buildService();
    const requested = slot('100000');
    const key = 'booking-discount-retry';
    const hash = computeBookingRequestHash({
      establishmentId: ESTABLISHMENT_ID,
      spaceId: SPACE_ID,
      playerId: USER_ID,
      startsAt: requested.startsAt,
      endsAt: requested.endsAt,
      paymentMethod: PaymentMethod.cash,
      discountCode: 'VERANO10',
    });
    openAgenda(prisma);
    slots.generate.mockReturnValue([requested]);
    discountCodes.resolveForBooking.mockResolvedValue({
      id: OWNER_ID,
      code: 'VERANO10',
      percentage: 10,
      amounts: {
        baseMinor: 100_000n,
        discountMinor: 10_000n,
        totalMinor: 90_000n,
      },
    });
    // La otra petición concurrente (mismo actor y misma clave) reclamó el
    // código antes: este intento pierde el UPDATE atómico.
    discountCodes.claimForBooking.mockRejectedValue(
      new AppError(
        422,
        'DISCOUNT_CODE_NOT_APPLICABLE',
        'El código no está disponible.',
      ),
    );
    prisma.booking.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(
        bookingRow({
          idempotencyKey: key,
          requestHash: hash,
          totalMinor: 90_000n,
          discountCode: 'VERANO10',
          discountPercent: 10,
          discountMinor: 10_000n,
        }),
      );
    installInsertTransaction(prisma, bookingRow({ id: BOOKING_ID }));

    const result = await service.createForPlayer(
      USER_ID,
      {
        spaceId: SPACE_ID,
        paymentMethod: PaymentMethod.cash,
        startsAt: requested.startsAt,
        endsAt: requested.endsAt,
        discountCode: 'verano10',
      },
      key,
    );

    expect(result.replay).toBe(true);
    expect(result.booking.id).toBe(BOOKING_ID);
    // Un replay no vuelve a avisar por correo.
    expect(notifications.notifyCreated).not.toHaveBeenCalled();
  });

  it('responde su propia reserva cuando el código se reclama antes de la lectura previa', async () => {
    const { service, prisma, slots, discountCodes, notifications, notices } =
      buildService();
    const requested = slot('100000');
    const key = 'booking-discount-preinsert';
    const hash = computeBookingRequestHash({
      establishmentId: ESTABLISHMENT_ID,
      spaceId: SPACE_ID,
      playerId: USER_ID,
      startsAt: requested.startsAt,
      endsAt: requested.endsAt,
      paymentMethod: PaymentMethod.cash,
      discountCode: 'VERANO10',
    });
    openAgenda(prisma);
    slots.generate.mockReturnValue([requested]);
    // La petición idéntica del mismo actor termina justo después del `replayOf`
    // inicial: cuando esta petición lee el código, ya está reclamado.
    discountCodes.resolveForBooking.mockRejectedValue(
      new AppError(
        422,
        'DISCOUNT_CODE_NOT_APPLICABLE',
        'El código no está disponible.',
      ),
    );
    prisma.booking.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(
        bookingRow({
          id: BOOKING_ID,
          idempotencyKey: key,
          requestHash: hash,
          totalMinor: 90_000n,
          discountCode: 'VERANO10',
          discountPercent: 10,
          discountMinor: 10_000n,
        }),
      );

    const result = await service.createForPlayer(
      USER_ID,
      {
        spaceId: SPACE_ID,
        paymentMethod: PaymentMethod.cash,
        startsAt: requested.startsAt,
        endsAt: requested.endsAt,
        discountCode: 'verano10',
      },
      key,
    );

    expect(result.replay).toBe(true);
    expect(result.booking.id).toBe(BOOKING_ID);
    // La reserva ya existía: no se abre una segunda transacción ni se reclama
    // otra vez el código.
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(discountCodes.claimForBooking).not.toHaveBeenCalled();
    expect(notifications.notifyCreated).not.toHaveBeenCalled();
    expect(notices.createForBooking).not.toHaveBeenCalled();
  });

  it('mantiene el conflicto del código cuando lo reclamó otra petición', async () => {
    const { service, prisma, slots, discountCodes, notifications } =
      buildService();
    const requested = slot('100000');
    openAgenda(prisma);
    slots.generate.mockReturnValue([requested]);
    discountCodes.resolveForBooking.mockRejectedValue(
      new AppError(
        422,
        'DISCOUNT_CODE_NOT_APPLICABLE',
        'El código no está disponible.',
      ),
    );
    // Nadie con esta clave de idempotencia creó la reserva: el código lo
    // consumió un tercero y el conflicto debe llegar al cliente.
    prisma.booking.findFirst.mockResolvedValue(null);

    await expectAppError(
      service.createForPlayer(
        USER_ID,
        {
          spaceId: SPACE_ID,
          paymentMethod: PaymentMethod.cash,
          startsAt: requested.startsAt,
          endsAt: requested.endsAt,
          discountCode: 'verano10',
        },
        'booking-discount-third-party',
      ),
      422,
      'DISCOUNT_CODE_NOT_APPLICABLE',
    );

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(notifications.notifyCreated).not.toHaveBeenCalled();
  });

  it('no oculta el conflicto de hash al recuperar un código reclamado', async () => {
    const { service, prisma, slots, discountCodes } = buildService();
    const requested = slot('100000');
    const key = 'booking-discount-hash-conflict';
    openAgenda(prisma);
    slots.generate.mockReturnValue([requested]);
    discountCodes.resolveForBooking.mockRejectedValue(
      new AppError(
        422,
        'DISCOUNT_CODE_NOT_APPLICABLE',
        'El código no está disponible.',
      ),
    );
    // La clave existe, pero con otra solicitud: recuperar su reserva sería
    // responder por una petición distinta.
    prisma.booking.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(
        bookingRow({
          idempotencyKey: key,
          requestHash: 'hash-de-otra-solicitud',
        }),
      );

    await expectAppError(
      service.createForPlayer(
        USER_ID,
        {
          spaceId: SPACE_ID,
          paymentMethod: PaymentMethod.cash,
          startsAt: requested.startsAt,
          endsAt: requested.endsAt,
          discountCode: 'verano10',
        },
        key,
      ),
      409,
      'IDEMPOTENCY_KEY_REUSED',
    );

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
