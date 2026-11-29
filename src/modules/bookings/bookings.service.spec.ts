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

import type { AppLogger } from '../../common/logging/app-logger.service';
import type {
  AuthorizationService,
  AuthorizedPrincipal,
  PermissionResolver,
} from '../../common/authz/authorization.types';
import { AppError } from '../../common/errors/app-error';
import type { PrismaService } from '../../prisma/prisma.service';
import type { SlotsService } from '../spaces/slots.service';
import type { BookingNotificationsService } from './booking-notifications.service';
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
  space: { findUnique: jest.Mock; findFirst: jest.Mock };
  user: { findUnique: jest.Mock };
  establishment: { findUnique: jest.Mock };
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
}

function buildService(): ServiceMocks {
  const prisma: PrismaMock = {
    space: { findUnique: jest.fn(), findFirst: jest.fn() },
    user: { findUnique: jest.fn() },
    establishment: { findUnique: jest.fn() },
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

  return {
    service: new BookingsService(
      prisma as unknown as PrismaService,
      slots as unknown as SlotsService,
      permissions as unknown as PermissionResolver,
      authorization as unknown as AuthorizationService,
      logger as unknown as AppLogger,
      notifications as unknown as BookingNotificationsService,
    ),
    prisma,
    slots,
    permissions,
    authorization,
    notifications,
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
});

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

describe('CU-17tj301jmm6 — valid own booking creation', () => {
  const IDEMPOTENCY_KEY = 'booking-create-0001';

  /**
   * The insert goes through `prisma.$transaction(async (tx) => ...)`: this
   * double runs the callback with a fake client so the raw INSERT stays
   * observable without a database.
   */
  function installInsertTransaction(
    prisma: PrismaMock,
    row: Record<string, unknown>,
  ): { $executeRaw: jest.Mock; booking: { findUniqueOrThrow: jest.Mock } } {
    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(1),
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

describe('CU-17tj301jmm7 — rejected booking attempts', () => {
  // `paymentMethod` is required by CreateBookingDto (`@IsEnum`), so a missing
  // value never reaches the service: the global ValidationPipe answers 400
  // VALIDATION_ERROR. That DTO boundary is covered in
  // src/common/validation/validation.spec.ts; the service has no duplicate
  // check to assert here.

  it('answers 409 SLOT_TAKEN with alternatives when the insert hits the exclusion constraint', async () => {
    const { service, prisma, slots, notifications } = buildService();
    const requested = slotFor(new Date(Date.now() + 2 * 60 * 60_000));
    const nextSlot = slotFor(new Date(Date.now() + 3 * 60 * 60_000));
    openAgenda(prisma);
    slots.generate.mockReturnValue([requested, nextSlot]);

    // The generator still emits the slot (availability is a DB decision); the
    // INSERT loses the race against another booking of the same range.
    const tx = {
      $executeRaw: jest.fn().mockRejectedValue({
        code: 'P2010',
        meta: { code: '23P01' },
      }),
      booking: { findUniqueOrThrow: jest.fn() },
    };
    prisma.$transaction.mockImplementation(
      async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
    );
    prisma.booking.findMany.mockResolvedValue([
      {
        startsAt: new Date(requested.startsAt),
        endsAt: new Date(requested.endsAt),
      },
    ]);

    const error = await expectAppError(
      service.createForPlayer(USER_ID, requestFor(requested, PaymentMethod.cash)),
      409,
      'SLOT_TAKEN',
    );

    expect(error.details).toEqual({
      spaceId: SPACE_ID,
      alternatives: [
        {
          startsAt: nextSlot.startsAt,
          endsAt: nextSlot.endsAt,
          priceMinor: nextSlot.priceMinor,
          currency: nextSlot.currency,
        },
      ],
    });
    expect(prisma.booking.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ spaceId: SPACE_ID }),
      }),
    );
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(tx.booking.findUniqueOrThrow).not.toHaveBeenCalled();
    expect(notifications.notifyCreated).not.toHaveBeenCalled();
  });

  it('answers 404 SPACE_NOT_FOUND for an inactive space without generating slots', async () => {
    const { service, prisma, slots } = buildService();
    prisma.space.findUnique.mockResolvedValue({
      id: SPACE_ID,
      establishmentId: ESTABLISHMENT_ID,
    });
    prisma.space.findFirst.mockResolvedValue({
      ...bookableSpace(EstablishmentStatus.active),
      status: SpaceStatus.inactive,
    });

    await expectAppError(
      service.createForPlayer(USER_ID, futureRequest()),
      404,
      'SPACE_NOT_FOUND',
    );

    expect(slots.generate).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('answers 404 ESTABLISHMENT_NOT_FOUND for a suspended establishment on the tenant route', async () => {
    const { service, prisma, slots, notifications } = buildService();
    prisma.space.findFirst
      .mockResolvedValueOnce({
        id: SPACE_ID,
        establishmentId: ESTABLISHMENT_ID,
      })
      .mockResolvedValueOnce(bookableSpace(EstablishmentStatus.suspended));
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
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(notifications.notifyCreated).not.toHaveBeenCalled();
  });
});

/**
 * CU-17tj301jmma — cancellation.
 *
 * `cancelMine` loads the row, asks Cerbos with the real attributes, then checks
 * the operational day close (`establishment.timezone` + `dayClose`) and the
 * player cancellation rules before writing. The harness only needs those two
 * extra reads; the rest reuses the mocks from the describes above.
 */
describe('CU-17tj301jmma — booking cancellation', () => {
  // `bookings_no_overlap` (prisma/migrations/20261127020000_bookings) is a
  // partial GiST constraint: only these statuses hold the slot. A cancelled
  // row falls out of the predicate, so the same range can be booked again.
  // The constraint itself lives in PostgreSQL, so from a mocked client we can
  // only assert the resulting status and the UPDATE, not the exclusion check.
  const SLOT_HOLDING_STATUSES: BookingStatus[] = [
    BookingStatus.pending_payment,
    BookingStatus.confirmed,
    BookingStatus.checked_in,
  ];

  /** Own, Cerbos-allowed booking whose local day is open. */
  function cancellableContext(row: Record<string, unknown> = bookingRow()) {
    const mocks = buildService();
    mocks.prisma.booking.findUnique.mockResolvedValue(row);
    mocks.prisma.establishment.findUnique.mockResolvedValue({
      timezone: 'America/Bogota',
    });
    mocks.prisma.dayClose.findUnique.mockResolvedValue(null);
    mocks.permissions.resolve.mockResolvedValue(playerPrincipal);
    mocks.authorization.can.mockResolvedValue(true);
    return mocks;
  }

  /** Runs the `$transaction` callback against a fake tx client. */
  function installCancelTransaction(
    prisma: PrismaMock,
    updated: Record<string, unknown>,
    changedCount = 1,
  ) {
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

  it('cancels the caller booking, keeps totalMinor and paymentMethod, and frees the slot', async () => {
    const row = bookingRow({
      paymentMethod: PaymentMethod.transfer,
      totalMinor: 42_000n,
    });
    const cancelled = {
      ...row,
      status: BookingStatus.cancelled,
      updatedAt: new Date('2026-11-29T12:00:00.000Z'),
    };
    const { service, prisma, notifications } = cancellableContext(row);
    const tx = installCancelTransaction(prisma, cancelled);

    const result = await service.cancelMine(USER_ID, BOOKING_ID);

    // Same booking, now cancelled, with its money fields untouched.
    expect(result).toEqual(
      expect.objectContaining({
        id: BOOKING_ID,
        publicCode: row.publicCode,
        playerId: USER_ID,
        status: BookingStatus.cancelled,
        paymentMethod: PaymentMethod.transfer,
        totalMinor: '42000',
        currency: 'COP',
      }),
    );

    // The only write is a status-only UPDATE scoped to the caller and a live
    // status: price and payment method are never sent, so they cannot change.
    expect(tx.booking.updateMany).toHaveBeenCalledTimes(1);
    const update = tx.booking.updateMany.mock.calls[0][0] as {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    };
    expect(update.where).toEqual({
      id: BOOKING_ID,
      playerId: USER_ID,
      status: {
        in: [BookingStatus.pending_payment, BookingStatus.confirmed],
      },
    });
    expect(update.data).toEqual({ status: BookingStatus.cancelled });

    // The row survives: the transaction reads the same row back after the
    // UPDATE (no DELETE) and the response keeps its identity.
    expect(tx.booking.findUniqueOrThrow).toHaveBeenCalledWith({
      where: { id: BOOKING_ID },
      select: expect.any(Object),
    });
    expect(SLOT_HOLDING_STATUSES).not.toContain(result.status);

    // The cancellation notice is requested once for the cancelled booking.
    expect(notifications.notifyCancelled).toHaveBeenCalledTimes(1);
    expect(notifications.notifyCancelled).toHaveBeenCalledWith(BOOKING_ID);
    expect(notifications.notifyCreated).not.toHaveBeenCalled();
  });

  it('answers a generic 404 for a foreign booking even when Cerbos allows the action', async () => {
    const { service, prisma, permissions, authorization } = buildService();
    prisma.booking.findUnique.mockResolvedValue(
      bookingRow({ playerId: OTHER_USER_ID, createdByUserId: OTHER_USER_ID }),
    );
    permissions.resolve.mockResolvedValue(platformPrincipal);
    authorization.can.mockResolvedValue(true);

    const error = await expectAppError(
      service.cancelMine(USER_ID, BOOKING_ID),
      404,
      'BOOKING_NOT_FOUND',
    );

    // Exactly the missing-booking response: ownership is never disclosed.
    expect((error.getResponse() as { message: string }).message).toBe(
      'La reserva no existe.',
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.booking.updateMany).not.toHaveBeenCalled();
  });

  it('answers 409 CANCELLATION_WINDOW_CLOSED once the slot already started', async () => {
    const startsAt = new Date(Date.now() - 60_000);
    const { service, prisma, notifications } = cancellableContext(
      bookingRow({
        startsAt,
        endsAt: new Date(startsAt.getTime() + 60 * 60_000),
      }),
    );

    await expectAppError(
      service.cancelMine(USER_ID, BOOKING_ID),
      409,
      'CANCELLATION_WINDOW_CLOSED',
    );

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(notifications.notifyCancelled).not.toHaveBeenCalled();
  });

  it.each([
    BookingStatus.cancelled,
    BookingStatus.expired,
    BookingStatus.completed,
    BookingStatus.no_show,
    BookingStatus.checked_in,
  ])('answers 409 INVALID_STATE for a booking in %s', async (status) => {
    const { service, prisma, notifications } = cancellableContext(
      bookingRow({ status }),
    );

    await expectAppError(
      service.cancelMine(USER_ID, BOOKING_ID),
      409,
      'INVALID_STATE',
    );

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(notifications.notifyCancelled).not.toHaveBeenCalled();
  });

  it('answers 409 BOOKING_EXPIRED for a pending hold past expiresAt', async () => {
    const { service, prisma, notifications } = cancellableContext(
      bookingRow({
        status: BookingStatus.pending_payment,
        expiresAt: new Date(Date.now() - 1_000),
      }),
    );

    await expectAppError(
      service.cancelMine(USER_ID, BOOKING_ID),
      409,
      'BOOKING_EXPIRED',
    );

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(notifications.notifyCancelled).not.toHaveBeenCalled();
  });

  it('answers 409 INVALID_STATE when the row changed between the read and the UPDATE', async () => {
    const { service, prisma, notifications } = cancellableContext();
    const tx = installCancelTransaction(prisma, bookingRow(), 0);

    await expectAppError(
      service.cancelMine(USER_ID, BOOKING_ID),
      409,
      'INVALID_STATE',
    );

    // The optimistic guard matched no row, so the read-back never runs.
    expect(tx.booking.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.booking.findUniqueOrThrow).not.toHaveBeenCalled();
    expect(notifications.notifyCancelled).not.toHaveBeenCalled();
  });
});
