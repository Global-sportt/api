import { MembershipStatus, UserStatus } from '@prisma/client';
import { AppError } from '../../common/errors/app-error';
import type { AppLogger } from '../../common/logging/app-logger.service';
import type { TenantRequestContext } from '../../common/types/express';
import type { PrismaService } from '../../prisma/prisma.service';
import { UserStatusService } from './user-status.service';

const ESTABLISHMENT_ID = 'e0000000-0000-4000-8000-000000000001';
const USER_ID = 'u0000000-0000-4000-8000-000000000001';
const ACTOR_ID = 'a0000000-0000-4000-8000-000000000001';
const MEMBERSHIP_ID = 'm0000000-0000-4000-8000-000000000001';

const STAFF_USER = {
  id: USER_ID,
  email: 'staff@example.com',
  status: UserStatus.active,
  profile: { displayName: 'Staff Uno' },
};

interface TxMock {
  $queryRaw: jest.Mock;
  user: { findUnique: jest.Mock; update: jest.Mock };
  membership: { findFirst: jest.Mock; count: jest.Mock };
  session: { findMany: jest.Mock; updateMany: jest.Mock };
  refreshToken: { updateMany: jest.Mock };
}

function buildTx(): TxMock {
  return {
    $queryRaw: jest.fn().mockResolvedValue([{ id: 'row' }]),
    user: {
      findUnique: jest.fn().mockResolvedValue(STAFF_USER),
      update: jest.fn().mockImplementation(
        ({ data }: { data: { status: UserStatus } }) =>
          Promise.resolve({ ...STAFF_USER, status: data.status }),
      ),
    },
    membership: {
      findFirst: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
    },
    session: {
      findMany: jest.fn().mockResolvedValue([{ id: 's1' }, { id: 's2' }]),
      updateMany: jest.fn().mockResolvedValue({ count: 2 }),
    },
    refreshToken: {
      updateMany: jest.fn().mockResolvedValue({ count: 2 }),
    },
  };
}

function tenant(isPlatformAdmin = false): TenantRequestContext {
  return {
    establishmentId: ESTABLISHMENT_ID,
    isPlatformAdmin,
    auditBypass: false,
  };
}

function membership(
  slugs: string[],
  status: MembershipStatus = MembershipStatus.active,
) {
  return {
    id: MEMBERSHIP_ID,
    userId: USER_ID,
    establishmentId: ESTABLISHMENT_ID,
    status,
    groups: slugs.map((slug) => ({ group: { slug } })),
    user: STAFF_USER,
  };
}

function expectBlockTarget(
  decide: jest.Mock,
  target: { targetIsOwner: boolean; targetIsStaff: boolean },
): void {
  expect(decide).toHaveBeenCalledWith(
    expect.objectContaining({ userId: ACTOR_ID }),
    'user',
    'block',
    expect.objectContaining(target),
  );
}

async function expectAppError(
  promise: Promise<unknown>,
  status: number,
  code: string,
): Promise<void> {
  try {
    await promise;
    throw new Error(`Se esperaba un AppError ${status} ${code}`);
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.getStatus()).toBe(status);
    expect(appError.code).toBe(code);
  }
}

describe('UserStatusService', () => {
  let tx: TxMock;
  let prisma: { $transaction: jest.Mock };
  let logger: { raw: { info: jest.Mock } };
  let authorization: { decide: jest.Mock; can: jest.Mock };
  let permissions: { resolve: jest.Mock };
  let service: UserStatusService;

  beforeEach(() => {
    tx = buildTx();
    prisma = {
      $transaction: jest.fn(),
    };
    prisma.$transaction.mockImplementation(
      (callback: (client: TxMock) => Promise<unknown>) => callback(tx),
    );
    logger = { raw: { info: jest.fn() } };
    authorization = {
      decide: jest.fn().mockResolvedValue({ allowed: true }),
      can: jest.fn().mockResolvedValue(true),
    };
    permissions = {
      resolve: jest.fn().mockResolvedValue({
        userId: ACTOR_ID,
        permissions: { 'user:block': 'establishment' },
        establishmentId: ESTABLISHMENT_ID,
        isPlatformAdmin: false,
      }),
    };
    service = new UserStatusService(
      prisma as unknown as PrismaService,
      logger as unknown as AppLogger,
      authorization as never,
      permissions as never,
    );
  });

  describe('plataforma', () => {
    it('suspende al usuario y revoca sesiones y refresh tokens', async () => {
      const result = await service.changePlatformStatus(
        ACTOR_ID,
        USER_ID,
        UserStatus.suspended,
      );

      expect(result).toEqual({
        id: USER_ID,
        email: 'staff@example.com',
        displayName: 'Staff Uno',
        status: UserStatus.suspended,
      });
      expect(tx.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: USER_ID },
          data: { status: UserStatus.suspended },
        }),
      );
      expect(tx.session.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['s1', 's2'] } },
        data: {
          revokedAt: expect.any(Date),
          revokedReason: 'user_suspended',
        },
      });
      expect(tx.refreshToken.updateMany).toHaveBeenCalledWith({
        where: { sessionId: { in: ['s1', 's2'] }, revokedAt: null },
        data: { revokedAt: expect.any(Date) },
      });
      expect(logger.raw.info).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'user.status_changed',
          actorId: ACTOR_ID,
          userId: USER_ID,
          from: UserStatus.active,
          to: UserStatus.suspended,
          scope: 'platform',
        }),
        'user.status_changed',
      );
    });

    it('reactiva sin revocar sesiones', async () => {
      tx.user.findUnique.mockResolvedValue({
        ...STAFF_USER,
        status: UserStatus.suspended,
      });

      const result = await service.changePlatformStatus(
        ACTOR_ID,
        USER_ID,
        UserStatus.active,
      );

      expect(result.status).toBe(UserStatus.active);
      expect(tx.session.updateMany).not.toHaveBeenCalled();
      expect(tx.refreshToken.updateMany).not.toHaveBeenCalled();
    });

    it('repetir el estado actual es un no-op sin escritura ni auditoría', async () => {
      const result = await service.changePlatformStatus(
        ACTOR_ID,
        USER_ID,
        UserStatus.active,
      );

      expect(result.status).toBe(UserStatus.active);
      expect(tx.user.update).not.toHaveBeenCalled();
      expect(tx.session.updateMany).not.toHaveBeenCalled();
      expect(logger.raw.info).not.toHaveBeenCalled();
    });

    it('rechaza un estado fuera del ciclo active/suspended', async () => {
      await expectAppError(
        service.changePlatformStatus(ACTOR_ID, USER_ID, UserStatus.deleted),
        400,
        'VALIDATION_ERROR',
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('devuelve 404 si el usuario no existe', async () => {
      tx.$queryRaw.mockResolvedValueOnce([]);

      await expectAppError(
        service.changePlatformStatus(ACTOR_ID, USER_ID, UserStatus.suspended),
        404,
        'USER_NOT_FOUND',
      );
    });

    it('no permite cambiar el estado de la propia cuenta', async () => {
      await expectAppError(
        service.changePlatformStatus(ACTOR_ID, ACTOR_ID, UserStatus.suspended),
        409,
        'CANNOT_CHANGE_OWN_STATUS',
      );
    });
  });

  describe('dueño de establecimiento', () => {
    it('bloquea a un staff activo de su sede y revoca sus sesiones', async () => {
      tx.membership.findFirst.mockResolvedValue(membership(['staff']));

      const result = await service.changeMemberUserStatus(
        tenant(),
        ACTOR_ID,
        ESTABLISHMENT_ID,
        MEMBERSHIP_ID,
        UserStatus.suspended,
      );

      expect(result).toEqual({
        membershipId: MEMBERSHIP_ID,
        userId: USER_ID,
        status: UserStatus.suspended,
      });
      expect(tx.session.updateMany).toHaveBeenCalled();
      expect(authorization.decide).toHaveBeenCalledWith(
        expect.objectContaining({ userId: ACTOR_ID }),
        'user',
        'block',
        expect.objectContaining({
          id: USER_ID,
          establishmentId: ESTABLISHMENT_ID,
          targetIsOwner: false,
          targetIsStaff: true,
        }),
      );
      expect(logger.raw.info).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'user.status_changed',
          establishmentId: ESTABLISHMENT_ID,
          membershipId: MEMBERSHIP_ID,
          scope: 'establishment',
        }),
        'user.status_changed',
      );
      // The membership row and establishment scope are the lookup keys.
      expect(tx.membership.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: MEMBERSHIP_ID, establishmentId: ESTABLISHMENT_ID },
        }),
      );
    });

    it('no puede bloquear a un owner de su sede', async () => {
      tx.membership.findFirst.mockResolvedValue(membership(['owner']));

      await expectAppError(
        service.changeMemberUserStatus(
          tenant(),
          ACTOR_ID,
          ESTABLISHMENT_ID,
          MEMBERSHIP_ID,
          UserStatus.suspended,
        ),
        403,
        'PERMISSION_DENIED',
      );
      expect(tx.user.update).not.toHaveBeenCalled();
    });

    it('rechaza si el PDP de objeto niega el bloqueo', async () => {
      tx.membership.findFirst.mockResolvedValue(membership(['staff']));
      authorization.decide.mockResolvedValue({ allowed: false });

      await expectAppError(
        service.changeMemberUserStatus(
          tenant(),
          ACTOR_ID,
          ESTABLISHMENT_ID,
          MEMBERSHIP_ID,
          UserStatus.suspended,
        ),
        403,
        'PERMISSION_DENIED',
      );

      expect(tx.user.update).not.toHaveBeenCalled();
    });

    it('no puede bloquear a un usuario sin grupo staff', async () => {
      tx.membership.findFirst.mockResolvedValue(membership(['player']));

      await expectAppError(
        service.changeMemberUserStatus(
          tenant(),
          ACTOR_ID,
          ESTABLISHMENT_ID,
          MEMBERSHIP_ID,
          UserStatus.suspended,
        ),
        403,
        'PERMISSION_DENIED',
      );
    });

    it('no puede tocar una membresía de otra sede (lookup acotado)', async () => {
      tx.membership.findFirst.mockResolvedValue(null);

      await expectAppError(
        service.changeMemberUserStatus(
          tenant(),
          ACTOR_ID,
          ESTABLISHMENT_ID,
          MEMBERSHIP_ID,
          UserStatus.suspended,
        ),
        404,
        'MEMBERSHIP_NOT_FOUND',
      );
      expect(tx.membership.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: MEMBERSHIP_ID, establishmentId: ESTABLISHMENT_ID },
        }),
      );
    });

    it('no puede bloquear a un usuario que es owner en otra sede', async () => {
      tx.membership.findFirst.mockResolvedValue(membership(['staff']));
      tx.membership.count.mockResolvedValue(1);

      await expectAppError(
        service.changeMemberUserStatus(
          tenant(),
          ACTOR_ID,
          ESTABLISHMENT_ID,
          MEMBERSHIP_ID,
          UserStatus.suspended,
        ),
        403,
        'PERMISSION_DENIED',
      );
      expect(tx.user.update).not.toHaveBeenCalled();
    });

    it('rechaza una membresía no activa', async () => {
      tx.membership.findFirst.mockResolvedValue(
        membership(['staff'], MembershipStatus.removed),
      );

      await expectAppError(
        service.changeMemberUserStatus(
          tenant(),
          ACTOR_ID,
          ESTABLISHMENT_ID,
          MEMBERSHIP_ID,
          UserStatus.suspended,
        ),
        409,
        'INVALID_STATE',
      );
    });

    it('el platform-admin puede bloquear un owner desde la ruta de membresía', async () => {
      tx.membership.findFirst.mockResolvedValue(membership(['owner']));
      tx.membership.count.mockResolvedValue(1);

      const result = await service.changeMemberUserStatus(
        tenant(true),
        ACTOR_ID,
        ESTABLISHMENT_ID,
        MEMBERSHIP_ID,
        UserStatus.suspended,
      );

      expect(result.status).toBe(UserStatus.suspended);
      expectBlockTarget(authorization.decide, { targetIsOwner: true, targetIsStaff: false });
    });

    it('repetir el estado actual es un no-op', async () => {
      tx.membership.findFirst.mockResolvedValue(membership(['staff']));

      const result = await service.changeMemberUserStatus(
        tenant(),
        ACTOR_ID,
        ESTABLISHMENT_ID,
        MEMBERSHIP_ID,
        UserStatus.active,
      );

      expect(result.status).toBe(UserStatus.active);
      expect(tx.user.update).not.toHaveBeenCalled();
      expect(tx.session.updateMany).not.toHaveBeenCalled();
    });
  });
});
