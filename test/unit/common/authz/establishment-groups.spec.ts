import { GroupScope, PermissionScope } from '@prisma/client';
import {
  OWNER_GRANT_CODES,
  STAFF_GRANT_CODES,
} from '@/common/authz/permissions';
import {
  provisionEstablishmentGroups,
} from '@/common/authz/establishment-groups';
import { ESTABLISHMENT_ID, OWNER_NAME, OWNER_SLUG, STAFF_SLUG } from '../mocks/common-fixtures';


const ALL_CODES = [...new Set([...OWNER_GRANT_CODES, ...STAFF_GRANT_CODES])];

type GroupRow = { id: string; slug: string; systemKey?: string | null };
type GrantRow = { permissionId: string; scope: PermissionScope };

function buildTx(
  options: {
    existingGroups?: GroupRow[];
    grantsByGroup?: Record<string, GrantRow[]>;
    permissionCodes?: string[];
  } = {},
) {
  const existingGroups = options.existingGroups ?? [];
  const grantsByGroup = options.grantsByGroup ?? {};
  const permissionCodes = options.permissionCodes ?? ALL_CODES;

  const tx = {
    permission: {
      findMany: jest
        .fn()
        .mockImplementation(
          ({ where }: { where: { code: { in: string[] } } }) =>
            Promise.resolve(
              where.code.in
                .filter((code) => permissionCodes.includes(code))
                .map((code) => ({ id: `perm-${code}`, code })),
            ),
        ),
    },
    securityGroup: {
      findFirst: jest
        .fn()
        .mockImplementation(
          ({
            where,
          }: {
            where: { systemKey?: string; slug?: string };
          }): Promise<GroupRow | null> =>
            Promise.resolve(
              existingGroups.find(
                (group) =>
                  (where.systemKey !== undefined &&
                    group.systemKey === where.systemKey) ||
                  (where.slug !== undefined && group.slug === where.slug),
              ) ?? null,
            ),
        ),
      create: jest
        .fn()
        .mockImplementation(
          ({
            data,
          }: {
            data: { slug: string; systemKey: string };
          }): Promise<GroupRow> =>
            Promise.resolve({
              id: `new-${data.slug}`,
              slug: data.slug,
              systemKey: data.systemKey,
            }),
        ),
      update: jest
        .fn()
        .mockImplementation(
          ({ where }: { where: { id: string } }): Promise<GroupRow> => {
            const group = existingGroups.find((item) => item.id === where.id);
            if (!group) throw new Error('missing group');
            return Promise.resolve(group);
          },
        ),
    },
    securityGroupPermission: {
      findMany: jest
        .fn()
        .mockImplementation(
          ({ where }: { where: { groupId: string } }): Promise<GrantRow[]> =>
            Promise.resolve(grantsByGroup[where.groupId] ?? []),
        ),
      create: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({}),
      delete: jest.fn().mockResolvedValue({}),
    },
  };

  return tx;
}

describe('provisionEstablishmentGroups', () => {
  it('crea los grupos owner y staff con sus concesiones de establishment', async () => {
    const tx = buildTx();

    await provisionEstablishmentGroups(tx as never, ESTABLISHMENT_ID);

    expect(tx.securityGroup.create).toHaveBeenCalledTimes(2);
    expect(tx.securityGroup.create).toHaveBeenCalledWith({
      data: {
        establishmentId: ESTABLISHMENT_ID,
        slug: OWNER_SLUG,
        name: OWNER_NAME,
        scope: GroupScope.establishment,
        isSystem: true,
        systemKey: 'establishment:owner',
      },
      select: { id: true },
    });
    expect(tx.securityGroupPermission.create).toHaveBeenCalledTimes(
      OWNER_GRANT_CODES.length + STAFF_GRANT_CODES.length,
    );
    expect(tx.securityGroupPermission.create).toHaveBeenCalledWith({
      data: {
        groupId: 'new-owner',
        permissionId: 'perm-establishment:read',
        scope: PermissionScope.establishment,
      },
    });
    expect(tx.securityGroupPermission.delete).not.toHaveBeenCalled();
  });

  it('es idempotente: no duplica grupos ni concesiones ya presentes', async () => {
    const grantsByGroup = {
      'existing-owner': OWNER_GRANT_CODES.map((code) => ({
        permissionId: `perm-${code}`,
        scope: PermissionScope.establishment,
      })),
      'existing-staff': STAFF_GRANT_CODES.map((code) => ({
        permissionId: `perm-${code}`,
        scope: PermissionScope.establishment,
      })),
    };
    const tx = buildTx({
      existingGroups: [
        { id: 'existing-owner', slug: OWNER_SLUG, systemKey: 'establishment:owner' },
        { id: 'existing-staff', slug: STAFF_SLUG, systemKey: 'establishment:staff' },
      ],
      grantsByGroup,
    });

    await provisionEstablishmentGroups(tx as never, ESTABLISHMENT_ID);

    expect(tx.securityGroup.create).not.toHaveBeenCalled();
    expect(tx.securityGroup.update).toHaveBeenCalledTimes(2);
    expect(tx.securityGroupPermission.create).not.toHaveBeenCalled();
    expect(tx.securityGroupPermission.delete).not.toHaveBeenCalled();
  });

  it('elimina concesiones que ya no están en el contrato del grupo', async () => {
    const tx = buildTx({
      existingGroups: [
        { id: 'existing-staff', slug: STAFF_SLUG, systemKey: 'establishment:staff' },
      ],
      grantsByGroup: {
        'existing-staff': [
          ...STAFF_GRANT_CODES.map((code) => ({
            permissionId: `perm-${code}`,
            scope: PermissionScope.establishment,
          })),
          // `space:create` permite establishment, pero no está en STAFF_GRANT_CODES.
          {
            permissionId: 'perm-space:create',
            scope: PermissionScope.establishment,
          },
        ],
      },
    });

    await provisionEstablishmentGroups(tx as never, ESTABLISHMENT_ID);

    expect(tx.securityGroupPermission.delete).toHaveBeenCalledWith({
      where: {
        groupId_permissionId: {
          groupId: 'existing-staff',
          permissionId: 'perm-space:create',
        },
      },
    });
  });

  it('falla cerrado y nombra los permisos que faltan en la base', async () => {
    const tx = buildTx({ permissionCodes: ['booking:read'] });

    await expect(
      provisionEstablishmentGroups(tx as never, ESTABLISHMENT_ID),
    ).rejects.toThrow(/Catálogo incompleto: faltan los permisos/);
    expect(tx.securityGroupPermission.create).not.toHaveBeenCalled();
  });
});
