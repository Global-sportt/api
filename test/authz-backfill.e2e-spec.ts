import { PermissionScope, PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { assertCatalogMatches } from '../src/common/authz/authz-catalog-check';
import { reconcileAuthz } from '../src/common/authz/authz-provisioning';
import { provisionEstablishmentGroups } from '../src/common/authz/establishment-groups';
import {
  PERMISSION_CATALOG,
  SYSTEM_KEY_OWNER,
  SYSTEM_KEY_STAFF,
} from '../src/common/authz/permissions';

jest.setTimeout(60_000);

/**
 * F-01 — backfill from an "old" database.
 *
 * Simulates a deploy where the code already knows new permission codes while
 * the database still has the previous catalogue and groups: the deploy task
 * must restore the missing permission, grant it to the existing system groups
 * and remove grants that are no longer part of the contract.
 */
describe('authz reconcile (backfill)', () => {
  const prisma = new PrismaClient();
  let establishmentId: string;

  beforeAll(async () => {
    const suffix = randomUUID().slice(0, 8);
    const establishment = await prisma.establishment.create({
      data: {
        name: 'Backfill E2E',
        slug: `backfill-${suffix}`,
        status: 'active',
      },
      select: { id: true },
    });
    establishmentId = establishment.id;
    await prisma.$transaction((tx) =>
      provisionEstablishmentGroups(tx, establishmentId),
    );
  });

  afterAll(async () => {
    await prisma.establishment.deleteMany({
      where: { id: establishmentId },
    });
    await prisma.$disconnect();
  });

  it('restaura un permiso ausente y lo concede a owner y staff', async () => {
    const victim = 'day:close';
    await prisma.permission.delete({ where: { code: victim } });
    await expect(
      prisma.permission.findUnique({ where: { code: victim } }),
    ).resolves.toBeNull();

    const result = await reconcileAuthz(prisma, {
      establishmentIds: [establishmentId],
    });

    expect(result.permissions).toBe(PERMISSION_CATALOG.length);

    const restored = await prisma.permission.findUniqueOrThrow({
      where: { code: victim },
    });
    const grants = await prisma.securityGroupPermission.findMany({
      where: {
        permissionId: restored.id,
        group: { establishmentId },
      },
      select: { scope: true, group: { select: { systemKey: true } } },
    });

    expect(grants.map((grant) => grant.group.systemKey).sort()).toEqual(
      [SYSTEM_KEY_OWNER, SYSTEM_KEY_STAFF].sort(),
    );
    expect(
      grants.every((grant) => grant.scope === PermissionScope.establishment),
    ).toBe(true);
  });

  it('elimina una concesión que ya no está en el contrato del grupo', async () => {
    const staff = await prisma.securityGroup.findFirstOrThrow({
      where: { establishmentId, systemKey: SYSTEM_KEY_STAFF },
      select: { id: true },
    });
    const spaceCreate = await prisma.permission.findUniqueOrThrow({
      where: { code: 'space:create' },
      select: { id: true },
    });

    // `space:create` permite establishment, pero no está en STAFF_GRANT_CODES.
    await prisma.securityGroupPermission.create({
      data: {
        groupId: staff.id,
        permissionId: spaceCreate.id,
        scope: PermissionScope.establishment,
      },
    });

    const result = await reconcileAuthz(prisma, {
      establishmentIds: [establishmentId],
    });

    expect(result.tenantGrants.removed).toBeGreaterThanOrEqual(1);
    await expect(
      prisma.securityGroupPermission.findUnique({
        where: {
          groupId_permissionId: {
            groupId: staff.id,
            permissionId: spaceCreate.id,
          },
        },
      }),
    ).resolves.toBeNull();
  });

  it('es idempotente: la segunda corrida no escribe nada', async () => {
    const result = await reconcileAuthz(prisma, {
      establishmentIds: [establishmentId],
    });

    expect(result.globalGrants).toEqual({
      added: 0,
      updated: 0,
      removed: 0,
    });
    expect(result.tenantGrants).toEqual({
      added: 0,
      updated: 0,
      removed: 0,
    });
  });

  it('el preflight nombra la diferencia y no arranca con el catálogo viejo', async () => {
    await prisma.permission.update({
      where: { code: 'space:read' },
      data: { isSensitive: true },
    });

    try {
      await expect(assertCatalogMatches(prisma)).rejects.toThrow(
        /isSensitive distinto en space:read/,
      );
    } finally {
      await prisma.permission.update({
        where: { code: 'space:read' },
        data: { isSensitive: false },
      });
    }

    await expect(assertCatalogMatches(prisma)).resolves.toBeUndefined();
  });
});
