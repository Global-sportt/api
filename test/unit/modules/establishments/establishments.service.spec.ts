import {
  EstablishmentStatus,
  MembershipStatus,
  UserStatus,
} from '@prisma/client';
import {
  provisionEstablishmentGroups,
} from '@/common/authz/establishment-groups';
import { AppError } from '@/common/errors/app-error';
import type { AppLogger } from '@/common/logging/app-logger.service';
import type { PrismaService } from '@/prisma/prisma.service';
import type { TenantRequestContext } from '@/common/types/express';
import {
  EstablishmentsService,
} from '@/modules/establishments/establishments.service';
import type {
  UpdateEstablishmentDto,
} from '@/modules/establishments/dto/update-establishment.dto';

jest.mock('@/common/authz/establishment-groups', () => ({
  provisionEstablishmentGroups: jest.fn(),
}));

const provisionMock =
  provisionEstablishmentGroups as jest.MockedFunction<
    typeof provisionEstablishmentGroups
  >;

const OWNER_GROUP = {
  id: 'group-owner-e1',
  slug: 'owner',
  name: 'Dueño de sede',
};
const STAFF_GROUP = { id: 'group-staff-e1', slug: 'staff', name: 'Staff' };
const TRANSFER_KEY = 'llave-transferencia-unitaria';

const ESTABLISHMENT = {
  id: 'e1',
  name: 'Cancha Norte',
  notifyOwnerOnBooking: false,
  slug: 'cancha-norte',
  timezone: 'America/Bogota',
  currency: 'COP',
  address: 'Calle 1',
  city: 'Bogotá',
  contactPhone: '+57 300 000 0000',
  contactEmail: 'sede@example.com',
  cancellationPolicy: null,
  usagePolicy: null,
  rules: null,
  status: EstablishmentStatus.active,
  createdAt: new Date('2026-11-26T12:00:00.000Z'),
};

interface TxMock {
  $queryRaw: jest.Mock;
  user: { findUnique: jest.Mock };
  establishment: {
    create: jest.Mock;
    findUnique: jest.Mock;
    update: jest.Mock;
    count: jest.Mock;
  };
  membership: {
    create: jest.Mock;
    findUnique: jest.Mock;
    findFirst: jest.Mock;
    update: jest.Mock;
    count: jest.Mock;
  };
  securityGroup: { findFirst: jest.Mock };
  membershipGroup: { create: jest.Mock; deleteMany: jest.Mock };
  space: { create: jest.Mock };
}

function buildTx(): TxMock {
  return {
    $queryRaw: jest
      .fn()
      .mockResolvedValue([
        { id: ESTABLISHMENT.id, transfer_key: TRANSFER_KEY },
      ]),
    user: { findUnique: jest.fn() },
    establishment: {
      create: jest.fn().mockResolvedValue(ESTABLISHMENT),
      findUnique: jest.fn(),
      update: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
    },
    membership: {
      create: jest.fn().mockResolvedValue({ id: 'm-new' }),
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn().mockResolvedValue({}),
      count: jest.fn().mockResolvedValue(2),
    },
    securityGroup: {
      findFirst: jest
        .fn()
        .mockImplementation(
          ({
            where,
          }: {
            where: { slug: string };
          }): Promise<typeof OWNER_GROUP> =>
            Promise.resolve(
              where.slug === OWNER_GROUP.slug ? OWNER_GROUP : STAFF_GROUP,
            ),
        ),
    },
    membershipGroup: {
      create: jest.fn().mockResolvedValue({}),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    space: {
      create: jest.fn().mockResolvedValue({
        id: 'space-default',
        name: 'Cancha principal',
        slug: 'principal',
        sport: 'futbol',
        presentationImageUrl: '/static/space-covers/futbol.jpg',
      }),
    },
  };
}

function tenant(isPlatformAdmin = false): TenantRequestContext {
  return {
    establishmentId: ESTABLISHMENT.id,
    isPlatformAdmin,
    auditBypass: false,
  };
}

function activeOwnerMembership(
  overrides: Partial<{
    id: string;
    userId: string;
    status: MembershipStatus;
    slugs: string[];
  }> = {},
) {
  const slugs = overrides.slugs ?? [OWNER_GROUP.slug];
  return {
    id: overrides.id ?? 'm-owner',
    userId: overrides.userId ?? 'u-owner',
    establishmentId: ESTABLISHMENT.id,
    status: overrides.status ?? MembershipStatus.active,
    createdAt: new Date('2026-11-26T12:00:00.000Z'),
    groups: slugs.map((slug) => ({
      group: slug === OWNER_GROUP.slug ? OWNER_GROUP : STAFF_GROUP,
    })),
  };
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

describe('EstablishmentsService', () => {
  let tx: TxMock;
  let prisma: {
    $transaction: jest.Mock;
    establishment: {
      findMany: jest.Mock;
      findUnique: jest.Mock;
      update: jest.Mock;
    };
    membership: { findMany: jest.Mock };
  };
  let logger: { raw: { info: jest.Mock } };
  let permissions: { resolve: jest.Mock };
  let config: { r2Config: { publicBaseUrl: string } | null };
  let service: EstablishmentsService;

  beforeEach(() => {
    tx = buildTx();
    prisma = {
      $transaction: jest.fn(),
      establishment: {
        findMany: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn(),
      },
      membership: { findMany: jest.fn() },
    };
    prisma.$transaction.mockImplementation(
      (callback: (client: TxMock) => Promise<unknown>) => callback(tx),
    );
    logger = { raw: { info: jest.fn() } };
    permissions = { resolve: jest.fn() };
    config = { r2Config: null };
    provisionMock.mockReset();
    provisionMock.mockResolvedValue(undefined);

    service = new EstablishmentsService(
      prisma as unknown as PrismaService,
      logger as unknown as AppLogger,
      permissions as never,
      config as never,
    );
  });

  describe('create', () => {
    const dto = {
      name: 'Cancha Norte',
      slug: 'cancha-norte',
      ownerUserId: 'u-owner',
      timezone: 'America/Bogota',
      currency: 'cop',
      transferKey: TRANSFER_KEY,
      address: 'Calle 123',
      city: 'Bogotá',
      contactEmail: 'contacto@sede.example',
      contactPhone: '+57 601 555 0101',
      sport: 'futbol' as const,
    };

    it('crea sede, grupos, membresía owner activa y asignación en una transacción', async () => {
      tx.user.findUnique.mockResolvedValue({
        id: 'u-owner',
        status: UserStatus.active,
      });
      tx.membership.create.mockResolvedValue({ id: 'm-owner' });

      const result = await service.create('admin-1', dto);

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(tx.user.findUnique).toHaveBeenCalledWith({
        where: { id: 'u-owner' },
        select: { id: true, status: true },
      });
      expect(tx.establishment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            name: 'Cancha Norte',
            slug: 'cancha-norte',
            status: EstablishmentStatus.active,
            currency: 'COP',
            transferKey: TRANSFER_KEY,
          }),
        }),
      );
      expect(provisionMock).toHaveBeenCalledWith(tx, ESTABLISHMENT.id);
      expect(tx.membership.create).toHaveBeenCalledWith({
        data: {
          userId: 'u-owner',
          establishmentId: ESTABLISHMENT.id,
          status: MembershipStatus.active,
        },
        select: { id: true },
      });
      expect(tx.membershipGroup.create).toHaveBeenCalledWith({
        data: {
          membershipId: 'm-owner',
          groupId: OWNER_GROUP.id,
          establishmentId: ESTABLISHMENT.id,
        },
      });
      expect(tx.space.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            establishmentId: ESTABLISHMENT.id,
            slug: 'principal',
            sport: 'futbol',
          }),
        }),
      );
      expect(result.defaultSpace.slug).toBe('principal');
      expect(result.defaultSpace.presentationImageUrl).toBeTruthy();
      expect(result.owner).toEqual({
        membershipId: 'm-owner',
        userId: 'u-owner',
        status: MembershipStatus.active,
        groups: [OWNER_GROUP.slug],
      });
      expect(logger.raw.info).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'establishment.created',
          actorId: 'admin-1',
          establishmentId: ESTABLISHMENT.id,
          ownerUserId: 'u-owner',
        }),
        'establishment.created',
      );
    });

    it('rechaza una segunda sede gratuita para el mismo owner (409 PLAN_LIMIT_REACHED)', async () => {
      tx.user.findUnique.mockResolvedValue({
        id: 'u-owner',
        status: UserStatus.active,
      });
      tx.establishment.count.mockResolvedValue(1);

      await expectAppError(
        service.create('admin-1', dto),
        409,
        'PLAN_LIMIT_REACHED',
      );

      expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
      const [lockSql, ownerArg] = tx.$queryRaw.mock.calls[0] as [
        string[],
        string,
      ];
      expect(lockSql.join('?')).toContain('pg_advisory_xact_lock');
      expect(lockSql.join('?')).toContain('establishment-owner');
      expect(ownerArg).toBe('u-owner');
      expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
        tx.establishment.count.mock.invocationCallOrder[0],
      );
      expect(tx.establishment.count).toHaveBeenCalledWith({
        where: {
          planId: 'free',
          memberships: {
            some: {
              userId: 'u-owner',
              status: MembershipStatus.active,
              groups: {
                some: { group: { systemKey: 'establishment:owner' } },
              },
            },
          },
        },
      });
      expect(tx.establishment.create).not.toHaveBeenCalled();
      expect(provisionMock).not.toHaveBeenCalled();
      expect(tx.membership.create).not.toHaveBeenCalled();
    });

    it('rechaza owner inexistente con 422 OWNER_NOT_FOUND y no crea nada', async () => {
      tx.user.findUnique.mockResolvedValue(null);

      await expectAppError(
        service.create('admin-1', dto),
        422,
        'OWNER_NOT_FOUND',
      );

      expect(tx.establishment.create).not.toHaveBeenCalled();
      expect(provisionMock).not.toHaveBeenCalled();
      expect(tx.membership.create).not.toHaveBeenCalled();
    });

    it('rechaza owner suspendido con 422 OWNER_NOT_FOUND', async () => {
      tx.user.findUnique.mockResolvedValue({
        id: 'u-owner',
        status: UserStatus.suspended,
      });

      await expectAppError(
        service.create('admin-1', dto),
        422,
        'OWNER_NOT_FOUND',
      );

      expect(tx.establishment.create).not.toHaveBeenCalled();
    });

    it('rechaza una zona horaria IANA inválida antes de abrir la transacción', async () => {
      await expectAppError(
        service.create('admin-1', { ...dto, timezone: 'No/Existe' }),
        400,
        'VALIDATION_ERROR',
      );

      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(tx.establishment.create).not.toHaveBeenCalled();
    });

    it('usa imagen de catálogo si la cancha no devuelve portada', async () => {
      tx.user.findUnique.mockResolvedValue({
        id: 'u-owner',
        status: UserStatus.active,
      });
      tx.membership.create.mockResolvedValue({ id: 'm-owner' });
      tx.space.create.mockResolvedValue({
        id: 'space-default',
        name: 'Cancha principal',
        slug: 'principal',
        sport: null,
        presentationImageUrl: null,
      });

      const result = await service.create('admin-1', dto);

      expect(result.defaultSpace.sport).toBe('futbol');
      expect(result.defaultSpace.presentationImageUrl).toMatch(/futbol/);
    });

    it('rechaza la llave de transferencias vacía o fuera de rango', async () => {
      for (const transferKey of ['', '   ', 'abc', 'x'.repeat(121)]) {
        await expectAppError(
          service.create('admin-1', { ...dto, transferKey }),
          400,
          'VALIDATION_ERROR',
        );
      }

      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(tx.establishment.create).not.toHaveBeenCalled();
    });
  });

  describe('addMembership', () => {
    const dto = { userId: 'u-target', groupSlug: 'staff' as const };

    beforeEach(() => {
      tx.user.findUnique.mockResolvedValue({
        id: 'u-target',
        status: UserStatus.active,
      });
    });

    it('un owner no puede asignar el grupo owner (403 PERMISSION_DENIED)', async () => {
      await expectAppError(
        service.addMembership(
          tenant(false),
          'owner-1',
          ESTABLISHMENT.id,
          {
            userId: 'u-target',
            groupSlug: 'owner',
          },
        ),
        403,
        'PERMISSION_DENIED',
      );

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('un owner puede asignar staff: upsert a active y asignación del grupo', async () => {
      tx.membership.findUnique.mockResolvedValue(null);

      const result = await service.addMembership(
        tenant(false),
        'owner-1',
        ESTABLISHMENT.id,
        dto,
      );

      expect(tx.$queryRaw).toHaveBeenCalled();
      expect(tx.membership.create).toHaveBeenCalledWith({
        data: {
          userId: 'u-target',
          establishmentId: ESTABLISHMENT.id,
          status: MembershipStatus.active,
        },
        select: { id: true },
      });
      expect(tx.membershipGroup.create).toHaveBeenCalledWith({
        data: {
          membershipId: 'm-new',
          groupId: STAFF_GROUP.id,
          establishmentId: ESTABLISHMENT.id,
        },
      });
      expect(result).toEqual(
        expect.objectContaining({
          id: 'm-new',
          status: MembershipStatus.active,
          groups: [{ slug: STAFF_GROUP.slug, name: STAFF_GROUP.name }],
        }),
      );
    });

    it('cuando reactiva una membresía existente reemplaza la asignación de grupo', async () => {
      tx.membership.findUnique.mockResolvedValue(
        activeOwnerMembership({
          id: 'm-existing',
          userId: 'u-target',
          status: MembershipStatus.removed,
        }),
      );
      tx.membership.count.mockResolvedValue(2);

      await service.addMembership(
        tenant(false),
        'owner-1',
        ESTABLISHMENT.id,
        dto,
      );

      expect(tx.membership.update).toHaveBeenCalledWith({
        where: { id: 'm-existing' },
        data: { status: MembershipStatus.active },
      });
      expect(tx.membershipGroup.deleteMany).toHaveBeenCalledWith({
        where: { membershipId: 'm-existing' },
      });
      expect(tx.membershipGroup.create).toHaveBeenCalledWith({
        data: {
          membershipId: 'm-existing',
          groupId: STAFF_GROUP.id,
          establishmentId: ESTABLISHMENT.id,
        },
      });
    });

    it('no degrada al último owner al hacer upsert de staff (409 INVALID_STATE)', async () => {
      tx.membership.findUnique.mockResolvedValue(
        activeOwnerMembership({ userId: 'u-target' }),
      );
      tx.membership.count.mockResolvedValue(1);

      await expectAppError(
        service.addMembership(
          tenant(false),
          'owner-1',
          ESTABLISHMENT.id,
          dto,
        ),
        409,
        'INVALID_STATE',
      );

      expect(tx.membership.update).not.toHaveBeenCalled();
      expect(tx.membershipGroup.deleteMany).not.toHaveBeenCalled();
    });

    it('permite degradar a un owner cuando existe otro owner activo', async () => {
      tx.membership.findUnique.mockResolvedValue(
        activeOwnerMembership({ userId: 'u-target' }),
      );
      tx.membership.count.mockResolvedValue(2);

      await service.addMembership(
        tenant(false),
        'owner-1',
        ESTABLISHMENT.id,
        dto,
      );

      expect(tx.membership.update).toHaveBeenCalled();
      expect(tx.membershipGroup.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ groupId: STAFF_GROUP.id }),
        }),
      );
    });

    it('un platform-admin puede asignar owner', async () => {
      tx.membership.findUnique.mockResolvedValue(null);

      const result = await service.addMembership(
        tenant(true),
        'admin-1',
        ESTABLISHMENT.id,
        { userId: 'u-target', groupSlug: 'owner' },
      );

      expect(result.groups[0]?.slug).toBe(OWNER_GROUP.slug);
    });

    it('no permite asignar owner a una sede sin llave (422 TRANSFER_KEY_REQUIRED)', async () => {
      tx.$queryRaw.mockResolvedValue([
        { id: ESTABLISHMENT.id, transfer_key: null },
      ]);

      await expectAppError(
        service.addMembership(
          tenant(true),
          'admin-1',
          ESTABLISHMENT.id,
          { userId: 'u-target', groupSlug: 'owner' },
        ),
        422,
        'TRANSFER_KEY_REQUIRED',
      );

      expect(tx.membership.create).not.toHaveBeenCalled();
      expect(tx.membershipGroup.create).not.toHaveBeenCalled();
    });

    it('rechaza usuario inexistente con 404 USER_NOT_FOUND', async () => {
      tx.user.findUnique.mockResolvedValue(null);

      await expectAppError(
        service.addMembership(
          tenant(false),
          'owner-1',
          ESTABLISHMENT.id,
          dto,
        ),
        404,
        'USER_NOT_FOUND',
      );

      expect(tx.membership.create).not.toHaveBeenCalled();
    });
  });

  describe('updateMembership', () => {
    it('rechaza una actualización vacía con 400 VALIDATION_ERROR', async () => {
      await expectAppError(
        service.updateMembership(
          tenant(false),
          'owner-1',
          ESTABLISHMENT.id,
          'm-1',
          {},
        ),
        400,
        'VALIDATION_ERROR',
      );

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('un owner no puede convertir staff en owner (403 PERMISSION_DENIED)', async () => {
      await expectAppError(
        service.updateMembership(
          tenant(false),
          'owner-1',
          ESTABLISHMENT.id,
          'm-1',
          { groupSlug: 'owner' },
        ),
        403,
        'PERMISSION_DENIED',
      );

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('un owner no puede reactivar una membresía owner retirada (403)', async () => {
      tx.membership.findFirst.mockResolvedValue(
        activeOwnerMembership({ status: MembershipStatus.removed }),
      );

      await expectAppError(
        service.updateMembership(
          tenant(false),
          'owner-1',
          ESTABLISHMENT.id,
          'm-owner',
          { status: MembershipStatus.active },
        ),
        403,
        'PERMISSION_DENIED',
      );

      expect(tx.membership.update).not.toHaveBeenCalled();
    });

    it('un platform-admin sí puede reactivar una membresía owner retirada', async () => {
      tx.membership.findFirst.mockResolvedValue(
        activeOwnerMembership({ status: MembershipStatus.removed }),
      );

      const result = await service.updateMembership(
        tenant(true),
        'admin-1',
        ESTABLISHMENT.id,
        'm-owner',
        { status: MembershipStatus.active },
      );

      expect(tx.membership.update).toHaveBeenCalledWith({
        where: { id: 'm-owner' },
        data: { status: MembershipStatus.active },
      });
      expect(result.groups[0]?.slug).toBe(OWNER_GROUP.slug);
    });

    it('protege al último owner al intentar suspenderlo (409 INVALID_STATE)', async () => {
      tx.membership.findFirst.mockResolvedValue(activeOwnerMembership());
      tx.membership.count.mockResolvedValue(1);

      await expectAppError(
        service.updateMembership(
          tenant(false),
          'owner-1',
          ESTABLISHMENT.id,
          'm-owner',
          { status: MembershipStatus.suspended },
        ),
        409,
        'INVALID_STATE',
      );

      expect(tx.membership.update).not.toHaveBeenCalled();
    });

    it('protege al último owner al intentar degradarlo a staff', async () => {
      tx.membership.findFirst.mockResolvedValue(activeOwnerMembership());
      tx.membership.count.mockResolvedValue(1);

      await expectAppError(
        service.updateMembership(
          tenant(false),
          'owner-1',
          ESTABLISHMENT.id,
          'm-owner',
          { groupSlug: 'staff' },
        ),
        409,
        'INVALID_STATE',
      );

      expect(tx.membership.update).not.toHaveBeenCalled();
      expect(tx.membershipGroup.deleteMany).not.toHaveBeenCalled();
    });

    it('permite degradar a owner si hay otro owner activo', async () => {
      tx.membership.findFirst.mockResolvedValue(activeOwnerMembership());
      tx.membership.count.mockResolvedValue(2);

      const result = await service.updateMembership(
        tenant(false),
        'owner-1',
        ESTABLISHMENT.id,
        'm-owner',
        { groupSlug: 'staff', status: MembershipStatus.active },
      );

      expect(tx.membership.update).toHaveBeenCalledWith({
        where: { id: 'm-owner' },
        data: { status: MembershipStatus.active },
      });
      expect(tx.membershipGroup.create).toHaveBeenCalledWith({
        data: {
          membershipId: 'm-owner',
          groupId: STAFF_GROUP.id,
          establishmentId: ESTABLISHMENT.id,
        },
      });
      expect(result.groups[0]?.slug).toBe(STAFF_GROUP.slug);
    });

    it('un owner puede suspender a un staff sin tocar el grupo', async () => {
      tx.membership.findFirst.mockResolvedValue(
        activeOwnerMembership({
          id: 'm-staff',
          userId: 'u-staff',
          slugs: [STAFF_GROUP.slug],
        }),
      );

      const result = await service.updateMembership(
        tenant(false),
        'owner-1',
        ESTABLISHMENT.id,
        'm-staff',
        { status: MembershipStatus.suspended },
      );

      expect(tx.membership.count).not.toHaveBeenCalled();
      expect(tx.membership.update).toHaveBeenCalledWith({
        where: { id: 'm-staff' },
        data: { status: MembershipStatus.suspended },
      });
      expect(result.groups[0]?.slug).toBe(STAFF_GROUP.slug);
    });

    it('rechaza una membresía de otro establecimiento con 404 MEMBERSHIP_NOT_FOUND', async () => {
      tx.membership.findFirst.mockResolvedValue(null);

      await expectAppError(
        service.updateMembership(
          tenant(false),
          'owner-1',
          ESTABLISHMENT.id,
          'm-other',
          { status: MembershipStatus.suspended },
        ),
        404,
        'MEMBERSHIP_NOT_FOUND',
      );

      expect(tx.membership.update).not.toHaveBeenCalled();
    });

    it('no promueve staff a owner sin llave (422 TRANSFER_KEY_REQUIRED)', async () => {
      tx.$queryRaw.mockResolvedValue([
        { id: ESTABLISHMENT.id, transfer_key: null },
      ]);
      tx.membership.findFirst.mockResolvedValue(
        activeOwnerMembership({
          id: 'm-staff',
          userId: 'u-staff',
          slugs: [STAFF_GROUP.slug],
        }),
      );

      await expectAppError(
        service.updateMembership(
          tenant(true),
          'admin-1',
          ESTABLISHMENT.id,
          'm-staff',
          { groupSlug: 'owner' },
        ),
        422,
        'TRANSFER_KEY_REQUIRED',
      );

      expect(tx.membership.update).not.toHaveBeenCalled();
      expect(tx.membershipGroup.deleteMany).not.toHaveBeenCalled();
    });
  });

  describe('removeMembership', () => {
    it('protege al último owner (409 INVALID_STATE)', async () => {
      tx.membership.findFirst.mockResolvedValue(activeOwnerMembership());
      tx.membership.count.mockResolvedValue(1);

      await expectAppError(
        service.removeMembership(
          tenant(false),
          'owner-1',
          ESTABLISHMENT.id,
          'm-owner',
        ),
        409,
        'INVALID_STATE',
      );

      expect(tx.membership.update).not.toHaveBeenCalled();
    });

    it('retira lógicamente a un staff (status removed)', async () => {
      tx.membership.findFirst.mockResolvedValue(
        activeOwnerMembership({
          id: 'm-staff',
          userId: 'u-staff',
          slugs: [STAFF_GROUP.slug],
        }),
      );

      const result = await service.removeMembership(
        tenant(false),
        'owner-1',
        ESTABLISHMENT.id,
        'm-staff',
      );

      expect(tx.membership.update).toHaveBeenCalledWith({
        where: { id: 'm-staff' },
        data: { status: MembershipStatus.removed },
      });
      expect(result.status).toBe(MembershipStatus.removed);
    });

    it('un platform-admin puede retirar un owner si queda otro activo', async () => {
      tx.membership.findFirst.mockResolvedValue(activeOwnerMembership());
      tx.membership.count.mockResolvedValue(2);

      const result = await service.removeMembership(
        tenant(true),
        'admin-1',
        ESTABLISHMENT.id,
        'm-owner',
      );

      expect(tx.membership.update).toHaveBeenCalledWith({
        where: { id: 'm-owner' },
        data: { status: MembershipStatus.removed },
      });
      expect(result.status).toBe(MembershipStatus.removed);
    });
  });

  describe('listMine', () => {
    it('devuelve solo las membresías del usuario con sus grupos', async () => {
      prisma.membership.findMany.mockResolvedValue([
        {
          id: 'm-owner',
          status: MembershipStatus.active,
          establishment: {
            id: ESTABLISHMENT.id,
            name: ESTABLISHMENT.name,
            slug: ESTABLISHMENT.slug,
            status: EstablishmentStatus.active,
          },
          groups: [{ group: { slug: OWNER_GROUP.slug } }],
        },
      ]);

      const result = await service.listMine('u-owner');

      expect(prisma.membership.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { userId: 'u-owner' } }),
      );
      expect(result).toEqual([
        {
          id: ESTABLISHMENT.id,
          name: ESTABLISHMENT.name,
          slug: ESTABLISHMENT.slug,
          status: MembershipStatus.active,
          groups: [OWNER_GROUP.slug],
        },
      ]);
    });
  });

  describe('update', () => {
    const profile = {
      name: 'Cancha Norte Renovada',
      timezone: 'America/Lima',
      currency: 'PEN',
      address: 'Av. Siempreviva 742',
      contactPhone: '+51 999 888 777',
      contactEmail: 'reservas@cancha.example',
      cancellationPolicy: 'Cancelación sin costo hasta 24 h antes.',
      usagePolicy: 'Uso exclusivo para actividades deportivas.',
      rules: 'Prohibido ingresar con alimentos.',
    };

    beforeEach(() => {
      prisma.establishment.findUnique.mockResolvedValue({
        id: ESTABLISHMENT.id,
      });
      prisma.establishment.update.mockResolvedValue({
        ...ESTABLISHMENT,
        ...profile,
      });
    });

    it('actualiza los campos del perfil y devuelve los nuevos valores con status', async () => {
      const result = await service.update('owner-1', ESTABLISHMENT.id, profile);

      expect(prisma.establishment.findUnique).toHaveBeenCalledWith({
        where: { id: ESTABLISHMENT.id },
        select: { id: true },
      });
      expect(prisma.establishment.update).toHaveBeenCalledWith({
        where: { id: ESTABLISHMENT.id },
        data: profile,
        select: expect.objectContaining({
          address: true,
          contactPhone: true,
          contactEmail: true,
          cancellationPolicy: true,
          usagePolicy: true,
          rules: true,
          status: true,
        }),
      });
      expect(result).toMatchObject({
        status: EstablishmentStatus.active,
        ...profile,
      });
    });

    it('rechaza un body vacío con 400 VALIDATION_ERROR sin tocar la base', async () => {
      await expectAppError(
        service.update('owner-1', ESTABLISHMENT.id, {}),
        400,
        'VALIDATION_ERROR',
      );

      expect(prisma.establishment.findUnique).not.toHaveBeenCalled();
      expect(prisma.establishment.update).not.toHaveBeenCalled();
    });

    it('rechaza una zona horaria que no es IANA válida', async () => {
      await expectAppError(
        service.update('owner-1', ESTABLISHMENT.id, {
          timezone: 'No/Existe',
        }),
        400,
        'VALIDATION_ERROR',
      );

      expect(prisma.establishment.update).not.toHaveBeenCalled();
    });

    it('rechaza una moneda que no son 3 letras mayúsculas', async () => {
      await expectAppError(
        service.update('owner-1', ESTABLISHMENT.id, { currency: 'cop' }),
        400,
        'VALIDATION_ERROR',
      );

      expect(prisma.establishment.update).not.toHaveBeenCalled();
    });

    it('guarda la foto de sede sólo si es del dominio configurado', async () => {
      const imageUrl = 'https://cdn.example.com/establishments/e1/profile/a.jpg';
      config.r2Config = { publicBaseUrl: 'https://cdn.example.com' };
      prisma.establishment.update.mockResolvedValue({
        ...ESTABLISHMENT,
        imageUrl,
      });

      const result = await service.update('owner-1', ESTABLISHMENT.id, {
        imageUrl,
      });

      expect(prisma.establishment.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: { imageUrl } }),
      );
      expect(result.imageUrl).toBe(imageUrl);
    });

    it('rechaza la foto de sede de un dominio ajeno sin tocar la base', async () => {
      config.r2Config = { publicBaseUrl: 'https://cdn.example.com' };

      await expectAppError(
        service.update('owner-1', ESTABLISHMENT.id, {
          imageUrl: 'https://cdn.example.com.evil.test/a.jpg',
        }),
        400,
        'VALIDATION_ERROR',
      );
      await expectAppError(
        service.update('owner-1', ESTABLISHMENT.id, {
          imageUrl: 'https://otro.example.com/a.jpg',
        }),
        400,
        'VALIDATION_ERROR',
      );

      expect(prisma.establishment.update).not.toHaveBeenCalled();
    });

    it('limpia la foto de sede con null o cadena vacía', async () => {
      config.r2Config = null;
      prisma.establishment.update.mockResolvedValue({
        ...ESTABLISHMENT,
        imageUrl: null,
      });

      await service.update('owner-1', ESTABLISHMENT.id, { imageUrl: null });
      expect(prisma.establishment.update).toHaveBeenLastCalledWith(
        expect.objectContaining({ data: { imageUrl: null } }),
      );

      await service.update('owner-1', ESTABLISHMENT.id, { imageUrl: '   ' });
      expect(prisma.establishment.update).toHaveBeenLastCalledWith(
        expect.objectContaining({ data: { imageUrl: null } }),
      );
    });

    it('edita el branding autorizado: logo, banner, colores y descripción', async () => {
      config.r2Config = { publicBaseUrl: 'https://cdn.example.com' };
      const branding = {
        description: 'Canchas de fútbol 5 y pádel en el norte de Bogotá.',
        logoUrl: 'https://cdn.example.com/establishments/e1/profile/logo.png',
        bannerUrl: 'https://cdn.example.com/establishments/e1/profile/banner.png',
        primaryColor: '#082b55',
        secondaryColor: '#087cc1',
      };
      prisma.establishment.update.mockResolvedValue({
        ...ESTABLISHMENT,
        ...branding,
      });

      const result = await service.update('owner-1', ESTABLISHMENT.id, branding);

      expect(prisma.establishment.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: branding }),
      );
      expect(result).toMatchObject(branding);
    });

    it('aplica la misma regla de imagen a imageUrl, logoUrl, bannerUrl y avatar', async () => {
      config.r2Config = { publicBaseUrl: 'https://cdn.example.com' };
      prisma.establishment.update.mockResolvedValue({
        ...ESTABLISHMENT,
        imageUrl: '/static/sede.jpg',
        logoUrl: 'https://cdn.example.com/establishments/e1/profile/logo.png',
        bannerUrl: 'https://cdn.example.com/establishments/e1/profile/banner.png',
      });

      await service.update('owner-1', ESTABLISHMENT.id, {
        imageUrl: '/static/sede.jpg',
        logoUrl: 'https://cdn.example.com/establishments/e1/profile/logo.png',
        bannerUrl: 'https://cdn.example.com/establishments/e1/profile/banner.png',
      });

      expect(prisma.establishment.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            imageUrl: '/static/sede.jpg',
            logoUrl: 'https://cdn.example.com/establishments/e1/profile/logo.png',
            bannerUrl:
              'https://cdn.example.com/establishments/e1/profile/banner.png',
          },
        }),
      );
    });

    it('rechaza branding de un dominio ajeno, con esquema inválido o URL larga', async () => {
      config.r2Config = { publicBaseUrl: 'https://cdn.example.com' };

      for (const payload of [
        { logoUrl: 'https://otro.example.com/logo.png' },
        { bannerUrl: 'https://cdn.example.com.evil.test/banner.png' },
        { logoUrl: '//cdn.example.com/logo.png' },
        { bannerUrl: 'http://cdn.example.com/banner.png' },
        { imageUrl: `https://cdn.example.com/${'x'.repeat(500)}.jpg` },
      ]) {
        await expectAppError(
          service.update('owner-1', ESTABLISHMENT.id, payload),
          400,
          'VALIDATION_ERROR',
        );
      }

      expect(prisma.establishment.update).not.toHaveBeenCalled();
    });

    it('rechaza colores de branding fuera del patrón hexadecimal', async () => {
      for (const payload of [
        { primaryColor: 'azul' },
        { secondaryColor: '#12345' },
        { primaryColor: '#1234567' },
      ]) {
        await expectAppError(
          service.update('owner-1', ESTABLISHMENT.id, payload),
          400,
          'VALIDATION_ERROR',
        );
      }

      expect(prisma.establishment.update).not.toHaveBeenCalled();
    });

    it('limpia el branding con null o cadena vacía', async () => {
      prisma.establishment.update.mockResolvedValue({
        ...ESTABLISHMENT,
        description: null,
        logoUrl: null,
        bannerUrl: null,
        primaryColor: null,
        secondaryColor: null,
      });

      await service.update('owner-1', ESTABLISHMENT.id, {
        description: '   ',
        logoUrl: '',
        bannerUrl: null,
        primaryColor: '  ',
        secondaryColor: null,
      });

      expect(prisma.establishment.update).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: {
            description: null,
            logoUrl: null,
            bannerUrl: null,
            primaryColor: null,
            secondaryColor: null,
          },
        }),
      );
    });

    it('rechaza textos por encima del límite del contrato', async () => {
      await expectAppError(
        service.update('owner-1', ESTABLISHMENT.id, {
          cancellationPolicy: 'x'.repeat(4001),
        }),
        400,
        'VALIDATION_ERROR',
      );

      await expectAppError(
        service.update('owner-1', ESTABLISHMENT.id, {
          address: 'x'.repeat(301),
        }),
        400,
        'VALIDATION_ERROR',
      );

      await expectAppError(
        service.update('owner-1', ESTABLISHMENT.id, {
          contactPhone: '1'.repeat(41),
        }),
        400,
        'VALIDATION_ERROR',
      );

      expect(prisma.establishment.update).not.toHaveBeenCalled();
    });

    it('responde 404 ESTABLISHMENT_NOT_FOUND si la sede no existe', async () => {
      prisma.establishment.findUnique.mockResolvedValue(null);

      await expectAppError(
        service.update('owner-1', ESTABLISHMENT.id, { name: 'Otra' }),
        404,
        'ESTABLISHMENT_NOT_FOUND',
      );

      expect(prisma.establishment.update).not.toHaveBeenCalled();
    });

    it('permite limpiar los campos de contacto enviando null', async () => {
      await service.update('owner-1', ESTABLISHMENT.id, {
        address: null,
        contactEmail: null,
      });

      expect(prisma.establishment.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { address: null, contactEmail: null },
        }),
      );
    });

    it('rota y limpia la llave en una transacción con lock y audita actor/alcance sin el valor', async () => {
      permissions.resolve.mockResolvedValue({
        permissions: { 'establishment:transfer-key': 'establishment' },
      });
      tx.establishment.update.mockResolvedValue({
        ...ESTABLISHMENT,
        transferKey: 'nueva-llave-2026',
      });

      const result = await service.rotateTransferKey(
        'owner-1',
        ESTABLISHMENT.id,
        '  nueva-llave-2026  ',
      );

      expect(permissions.resolve).toHaveBeenCalledWith(
        'owner-1',
        ESTABLISHMENT.id,
      );
      expect(tx.$queryRaw).toHaveBeenCalled();
      expect(tx.establishment.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { transferKey: 'nueva-llave-2026' },
        }),
      );
      expect(result.transferKey).toBe('nueva-llave-2026');
      expect(logger.raw.info).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'establishment.transfer_key_rotated',
          actorId: 'owner-1',
          establishmentId: ESTABLISHMENT.id,
          scope: 'establishment',
          cleared: false,
          changed: true,
        }),
        'establishment.transfer_key_rotated',
      );
      expect(JSON.stringify(logger.raw.info.mock.calls)).not.toContain(
        'nueva-llave-2026',
      );

      tx.establishment.update.mockResolvedValue({
        ...ESTABLISHMENT,
        transferKey: null,
      });
      await service.rotateTransferKey('owner-1', ESTABLISHMENT.id, '   ');
      expect(tx.establishment.update).toHaveBeenLastCalledWith(
        expect.objectContaining({ data: { transferKey: null } }),
      );
      expect(logger.raw.info).toHaveBeenLastCalledWith(
        expect.objectContaining({ cleared: true, changed: true }),
        'establishment.transfer_key_rotated',
      );
    });

    it('rechaza un body sin llave o una llave corta sin abrir transacción', async () => {
      await expectAppError(
        service.rotateTransferKey('owner-1', ESTABLISHMENT.id, undefined),
        400,
        'VALIDATION_ERROR',
      );
      await expectAppError(
        service.rotateTransferKey('owner-1', ESTABLISHMENT.id, 'abc'),
        400,
        'VALIDATION_ERROR',
      );

      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(permissions.resolve).not.toHaveBeenCalled();
    });

    it('audita actor, sede y nombres de campos sin registrar valores', async () => {
      await service.update('owner-1', ESTABLISHMENT.id, profile);

      expect(logger.raw.info).toHaveBeenCalledWith(
        {
          event: 'establishment.updated',
          actorId: 'owner-1',
          establishmentId: ESTABLISHMENT.id,
          changedFields: [
            'name',
            'timezone',
            'currency',
            'address',
            'contactPhone',
            'contactEmail',
            'cancellationPolicy',
            'usagePolicy',
            'rules',
          ],
          decision: 'allow',
        },
        'establishment.updated',
      );

      const [payload] = logger.raw.info.mock.calls[0] as [
        Record<string, unknown>,
      ];
      const serialized = JSON.stringify(payload);
      expect(serialized).not.toContain(profile.contactPhone);
      expect(serialized).not.toContain(profile.contactEmail);
      expect(serialized).not.toContain(profile.address);
      expect(serialized).not.toContain(profile.rules);
    });

    it('guarda notifyOwnerOnBooking y lo incluye en la respuesta', async () => {
      await service.update('owner-1', ESTABLISHMENT.id, {
        notifyOwnerOnBooking: true,
      });

      expect(prisma.establishment.update).toHaveBeenCalledWith({
        where: { id: ESTABLISHMENT.id },
        data: { notifyOwnerOnBooking: true },
        select: expect.objectContaining({ notifyOwnerOnBooking: true }),
      });
    });

    it('rechaza notifyOwnerOnBooking nulo', async () => {
      await expectAppError(
        service.update('owner-1', ESTABLISHMENT.id, {
          notifyOwnerOnBooking: null,
        } as unknown as UpdateEstablishmentDto),
        400,
        'VALIDATION_ERROR',
      );

      expect(prisma.establishment.update).not.toHaveBeenCalled();
    });
  });

  describe('changeStatus', () => {
    it('suspende una sede activa, escribe solo status y audita from/to', async () => {
      tx.establishment.findUnique.mockResolvedValue(ESTABLISHMENT);
      tx.establishment.update.mockResolvedValue({
        ...ESTABLISHMENT,
        status: EstablishmentStatus.suspended,
      });

      const result = await service.changeStatus(
        'admin-1',
        ESTABLISHMENT.id,
        EstablishmentStatus.suspended,
      );

      expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
      expect(tx.establishment.update).toHaveBeenCalledWith({
        where: { id: ESTABLISHMENT.id },
        data: { status: EstablishmentStatus.suspended },
        select: expect.any(Object),
      });
      expect(result.status).toBe(EstablishmentStatus.suspended);
      expect(logger.raw.info).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'establishment.status_changed',
          actorId: 'admin-1',
          establishmentId: ESTABLISHMENT.id,
          from: EstablishmentStatus.active,
          to: EstablishmentStatus.suspended,
          decision: 'allow',
        }),
        'establishment.status_changed',
      );
    });

    it('reactiva una sede suspendida y audita la transición inversa', async () => {
      tx.establishment.findUnique.mockResolvedValue({
        ...ESTABLISHMENT,
        status: EstablishmentStatus.suspended,
      });
      tx.establishment.update.mockResolvedValue(ESTABLISHMENT);

      const result = await service.changeStatus(
        'admin-1',
        ESTABLISHMENT.id,
        EstablishmentStatus.active,
      );

      expect(tx.establishment.update).toHaveBeenCalledWith({
        where: { id: ESTABLISHMENT.id },
        data: { status: EstablishmentStatus.active },
        select: expect.any(Object),
      });
      expect(result.status).toBe(EstablishmentStatus.active);
      expect(logger.raw.info).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'establishment.status_changed',
          actorId: 'admin-1',
          establishmentId: ESTABLISHMENT.id,
          from: EstablishmentStatus.suspended,
          to: EstablishmentStatus.active,
        }),
        'establishment.status_changed',
      );
    });

    it('repetir el estado actual es idempotente: sin escritura ni auditoría', async () => {
      tx.establishment.findUnique.mockResolvedValue(ESTABLISHMENT);

      const result = await service.changeStatus(
        'admin-1',
        ESTABLISHMENT.id,
        EstablishmentStatus.active,
      );

      expect(result.status).toBe(EstablishmentStatus.active);
      expect(tx.establishment.update).not.toHaveBeenCalled();
      expect(logger.raw.info).not.toHaveBeenCalled();
    });

    it('rechaza una transición desde pending con 409 INVALID_STATE', async () => {
      tx.establishment.findUnique.mockResolvedValue({
        ...ESTABLISHMENT,
        status: EstablishmentStatus.pending,
      });

      await expectAppError(
        service.changeStatus(
          'admin-1',
          ESTABLISHMENT.id,
          EstablishmentStatus.suspended,
        ),
        409,
        'INVALID_STATE',
      );

      expect(tx.establishment.update).not.toHaveBeenCalled();
      expect(logger.raw.info).not.toHaveBeenCalled();
    });

    it('rechaza un estado destino fuera del contrato con 400 VALIDATION_ERROR', async () => {
      await expectAppError(
        service.changeStatus(
          'admin-1',
          ESTABLISHMENT.id,
          EstablishmentStatus.pending,
        ),
        400,
        'VALIDATION_ERROR',
      );

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('responde 404 ESTABLISHMENT_NOT_FOUND si la sede no existe', async () => {
      tx.$queryRaw.mockResolvedValue([]);

      await expectAppError(
        service.changeStatus(
          'admin-1',
          ESTABLISHMENT.id,
          EstablishmentStatus.suspended,
        ),
        404,
        'ESTABLISHMENT_NOT_FOUND',
      );

      expect(tx.establishment.findUnique).not.toHaveBeenCalled();
    });
  });
});
