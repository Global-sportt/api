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
import type {
  AuthorizationService,
  AuthorizedPrincipal,
  PermissionResolver,
} from '@/common/authz/authorization.types';
import { AppError } from '@/common/errors/app-error';
import { wallClockToUtc } from '@/common/time/zoned-time';
import type { PrismaService } from '@/prisma/prisma.service';
import type { SlotsService } from '@/modules/spaces/slots.service';
import type { BookingNotificationsService } from './booking-notifications.service';
import type { BookingNoticesService } from './booking-notices.service';
import { computeBookingRequestHash } from './booking-idempotency';
import {
  BOOKING_START_TOLERANCE_MS,
  BookingsService,
  assertStartsAtNotInPast,
} from './bookings.service';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';
const ESTABLISHMENT_ID = '33333333-3333-4333-8333-333333333333';
const SPACE_ID = '44444444-4444-4444-8444-444444444444';
const BOOKING_ID = '55555555-5555-4555-8555-555555555555';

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
    findUniqueOrThrow: jest.Mock;
  };
  scheduleException: { findFirst: jest.Mock };
  dayClose: { findUnique: jest.Mock };
  $transaction: jest.Mock;
}

interface ServiceMocks {
  service: BookingsService;
  prisma: PrismaMock;
  slots: { generate: jest.Mock };
  permissions: { resolve: jest.Mock };
  authorization: { can: jest.Mock; plan: jest.Mock };
  notifications: { notifyCreated: jest.Mock; notifyCancelled: jest.Mock };
  notices: { createForBooking: jest.Mock };
  logger: { raw: { info: jest.Mock }; error: jest.Mock };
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
      findUniqueOrThrow: jest.fn(),
    },
    scheduleException: { findFirst: jest.fn() },
    dayClose: { findUnique: jest.fn() },
    $transaction: jest.fn(),
  };
  const slots = { generate: jest.fn() };
  const permissions = { resolve: jest.fn() };
  const authorization = { can: jest.fn(), plan: jest.fn() };
  const logger = { raw: { info: jest.fn() }, error: jest.fn() };
  const notifications = {
    notifyCreated: jest.fn().mockResolvedValue(undefined),
    notifyCancelled: jest.fn().mockResolvedValue(undefined),
  };
  const notices = { createForBooking: jest.fn().mockResolvedValue(undefined) };

  return {
    service: new BookingsService(
      prisma as unknown as PrismaService,
      slots as unknown as SlotsService,
      permissions as unknown as PermissionResolver,
      authorization as unknown as AuthorizationService,
      logger as unknown as AppLogger,
      notifications as unknown as BookingNotificationsService,
      notices as unknown as BookingNoticesService,
    ),
    prisma,
    slots,
    permissions,
    authorization,
    notifications,
    notices,
    logger,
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
      timezone: 'America/Bogota',
      currency: 'COP',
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
    currency: 'COP',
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
        currency: 'COP',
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
        currency: 'COP',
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

    it('rechaza una reserva que ya no está pendiente de pago', async () => {
      const { service, prisma, permissions, authorization } = buildService();
      prisma.booking.findUnique.mockResolvedValue(
        transferRow({ status: BookingStatus.confirmed }),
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
      currency: 'COP',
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
    booking: { findUniqueOrThrow: jest.Mock };
  } {
    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      // `lockTransferKeyForBooking` reads the key with FOR SHARE when the
      // booking is paid by transfer; cash/card never reach this query.
      $queryRaw: jest
        .fn()
        .mockResolvedValue([{ transfer_key: 'llave-transferencia-unitaria' }]),
      booking: { findUniqueOrThrow: jest.fn().mockResolvedValue(row) },
    };
    prisma.$transaction.mockImplementation(
      async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
    );
    return tx;
  }

  it.each([PaymentMethod.cash, PaymentMethod.transfer, PaymentMethod.card])(
    'creates a confirmed own booking paid with %s and persists payment_method in the raw INSERT',
    async (paymentMethod) => {
      const { service, prisma, slots, notifications } = buildService();
      const slot = slotFor(new Date(Date.now() + 2 * 60 * 60_000));
      openAgenda(prisma);
      slots.generate.mockReturnValue([slot]);
      const tx = installInsertTransaction(
        prisma,
        bookingRow({
          startsAt: new Date(slot.startsAt),
          endsAt: new Date(slot.endsAt),
          paymentMethod,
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
          status: BookingStatus.confirmed,
          paymentMethod,
          totalMinor: '25000',
          currency: 'COP',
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

      expect(notifications.notifyCreated).toHaveBeenCalledTimes(1);
      expect(notifications.notifyCreated).toHaveBeenCalledWith(BOOKING_ID);
    },
  );

  it('replays the same key and hash with replay=true and no second INSERT', async () => {
    const { service, prisma, slots, notifications } = buildService();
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
  const TIMEZONE = 'America/Bogota';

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
    booking: {
      updateMany: jest.Mock;
      findUniqueOrThrow: jest.Mock;
    };
  } {
    const tx = {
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

    it('deny cancela, audita booking.denied y avisa la cancelación', async () => {
      const { service, prisma, logger, notifications } = buildService();
      const row = bookingRow({ status: BookingStatus.confirmed });
      openDay(prisma);
      prisma.booking.findFirst.mockResolvedValue(row);
      installTransition(prisma, { ...row, status: BookingStatus.cancelled });

      const result = await service.deny(USER_ID, ESTABLISHMENT_ID, BOOKING_ID);

      expect(result.status).toBe(BookingStatus.cancelled);
      expect(logger.raw.info).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'booking.denied' }),
        'booking.denied',
      );
      expect(notifications.notifyCancelled).toHaveBeenCalledWith(BOOKING_ID);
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

  function privateMethods(service: BookingsService): PrivateBookingMethods {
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
      const { service, prisma } = buildService();
      prisma.booking.findMany.mockResolvedValue([]);
      const before = Date.now();

      await privateMethods(service).loadOccupiedRanges(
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
      const { service, prisma } = buildService();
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

      const ranges = await privateMethods(service).loadOccupiedRanges(
        SPACE_ID,
        '2030-01-15',
        TIMEZONE,
      );

      expect(ranges).toEqual(occupied);
    });

    it('respeta el día de 23 horas cuando la zona cambia de horario', async () => {
      const { service, prisma } = buildService();
      prisma.booking.findMany.mockResolvedValue([]);

      // 2030-03-10 in America/New_York is a DST start day.
      await privateMethods(service).loadOccupiedRanges(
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
        currency: 'COP',
        available: true as const,
      };
    }

    it('excluye la franja pedida y las ocupadas, ordena por cercanía y limita a tres', async () => {
      const { service, prisma } = buildService();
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

      const alternatives = await privateMethods(service).loadAlternatives({
        spaceId: SPACE_ID,
        localDate: '2030-01-15',
        timezone: TIMEZONE,
        startsAtIso: requested.startsAt,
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
        currency: 'COP',
      });
    });

    it('devuelve una lista vacía cuando todas las franjas están ocupadas o es la pedida', async () => {
      const { service, prisma } = buildService();
      const requested = slot(10 * 60);
      prisma.booking.findMany.mockResolvedValue([
        {
          startsAt: new Date(requested.startsAt),
          endsAt: new Date(requested.endsAt),
        },
      ]);

      const alternatives = await privateMethods(service).loadAlternatives({
        spaceId: SPACE_ID,
        localDate: '2030-01-15',
        timezone: TIMEZONE,
        startsAtIso: requested.startsAt,
        allSlots: [requested],
      });

      expect(alternatives).toEqual([]);
    });
  });
});
