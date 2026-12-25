import {
  GroupScope,
  PermissionScope,
  Prisma,
  PrismaClient,
} from '@prisma/client';
import {
  OWNER_GRANT_CODES,
  OWNER_GROUP_SLUG,
  PERMISSION_CATALOG,
  PLATFORM_ADMIN_GRANT_CODES,
  PLATFORM_ADMIN_GROUP_SLUG,
  PLAYER_GRANT_CODES,
  PLAYER_GROUP_SLUG,
  STAFF_GRANT_CODES,
  STAFF_GROUP_SLUG,
  SYSTEM_KEY_OWNER,
  SYSTEM_KEY_PLATFORM_ADMIN,
  SYSTEM_KEY_PLAYER,
  SYSTEM_KEY_STAFF,
  type PermissionCode,
} from './permissions';

/**
 * Prisma client or an interactive transaction. The provisioning code must run
 * inside the caller's transaction when it is part of an establishment creation
 * so a failure cannot leave a tenant without its system groups.
 */
export type AuthzDb = Prisma.TransactionClient;

export interface GrantCounts {
  added: number;
  updated: number;
  removed: number;
}

export interface AuthzReconcileResult {
  permissions: number;
  establishments: number;
  playerGroupId: string;
  platformAdminGroupId: string;
  globalGrants: GrantCounts;
  tenantGrants: GrantCounts;
}

export function emptyGrantCounts(): GrantCounts {
  return { added: 0, updated: 0, removed: 0 };
}

export function addGrantCounts(target: GrantCounts, next: GrantCounts): void {
  target.added += next.added;
  target.updated += next.updated;
  target.removed += next.removed;
}

/**
 * Upserts every permission in `PERMISSION_CATALOG`. This is what makes a
 * deploy able to add a code (`user:block`, `booking:confirm`, …) before any
 * request needs it: the catalogue is the source of truth, not a migration.
 */
export async function upsertCatalogPermissions(
  db: AuthzDb,
): Promise<Map<string, string>> {
  for (const permission of PERMISSION_CATALOG) {
    await db.permission.upsert({
      where: { code: permission.code },
      create: {
        code: permission.code,
        resource: permission.resource,
        action: permission.action,
        allowedScopes: [...permission.allowedScopes],
        isSensitive: permission.isSensitive,
      },
      update: {
        resource: permission.resource,
        action: permission.action,
        allowedScopes: [...permission.allowedScopes],
        isSensitive: permission.isSensitive,
      },
    });
  }

  const rows = await db.permission.findMany({
    select: { id: true, code: true },
  });

  return new Map(rows.map((row) => [row.code, row.id]));
}

/**
 * Makes the group's grants exactly `codes` at `scope`:
 * - creates the missing ones,
 * - fixes a grant stored at another scope,
 * - deletes grants that are no longer part of the contract.
 *
 * The delete branch is the difference with the old `upsert`-only provisioning:
 * removing a code from `OWNER_GRANT_CODES`/`STAFF_GRANT_CODES` now takes the
 * permission away from existing groups instead of leaving a stale grant.
 */
export async function reconcileGroupGrants(
  db: AuthzDb,
  groupId: string,
  codes: readonly PermissionCode[],
  scope: PermissionScope,
): Promise<GrantCounts> {
  const permissions = await db.permission.findMany({
    where: { code: { in: [...codes] } },
    select: { id: true, code: true },
  });
  const idByCode = new Map(
    permissions.map((permission) => [permission.code, permission.id]),
  );

  const missing = codes.filter((code) => !idByCode.has(code));
  if (missing.length > 0) {
    throw new Error(
      `Catálogo incompleto: faltan los permisos ${missing.join(', ')}. ` +
        'Ejecuta "npm run authz:reconcile" antes de provisionar grupos.',
    );
  }

  const desired = new Set(
    codes.map((code) => idByCode.get(code) as string),
  );
  const current = await db.securityGroupPermission.findMany({
    where: { groupId },
    select: { permissionId: true, scope: true },
  });
  const currentIds = new Set(current.map((grant) => grant.permissionId));
  const counts = emptyGrantCounts();

  for (const grant of current) {
    if (!desired.has(grant.permissionId)) {
      await db.securityGroupPermission.delete({
        where: {
          groupId_permissionId: {
            groupId,
            permissionId: grant.permissionId,
          },
        },
      });
      counts.removed += 1;
      continue;
    }

    if (grant.scope !== scope) {
      await db.securityGroupPermission.update({
        where: {
          groupId_permissionId: {
            groupId,
            permissionId: grant.permissionId,
          },
        },
        data: { scope },
      });
      counts.updated += 1;
    }
  }

  for (const permissionId of desired) {
    if (currentIds.has(permissionId)) continue;

    await db.securityGroupPermission.create({
      data: { groupId, permissionId, scope },
    });
    counts.added += 1;
  }

  return counts;
}

async function ensureGroup(
  db: AuthzDb,
  input: {
    establishmentId: string | null;
    slug: string;
    name: string;
    systemKey: string;
    scope: GroupScope;
  },
): Promise<{ id: string }> {
  // The tenant unique index is partial, so PostgreSQL cannot infer it with
  // ON CONFLICT. Find by the immutable system key first and fall back to the
  // slug only to adopt a row created by an older version of the seed.
  const existing =
    (await db.securityGroup.findFirst({
      where: {
        establishmentId: input.establishmentId,
        systemKey: input.systemKey,
      },
      select: { id: true },
    })) ??
    (await db.securityGroup.findFirst({
      where: {
        establishmentId: input.establishmentId,
        slug: input.slug,
      },
      select: { id: true },
    }));

  if (existing) {
    return db.securityGroup.update({
      where: { id: existing.id },
      data: {
        slug: input.slug,
        name: input.name,
        scope: input.scope,
        isSystem: true,
        systemKey: input.systemKey,
      },
      select: { id: true },
    });
  }

  return db.securityGroup.create({
    data: {
      establishmentId: input.establishmentId,
      slug: input.slug,
      name: input.name,
      scope: input.scope,
      isSystem: true,
      systemKey: input.systemKey,
    },
    select: { id: true },
  });
}

/** Reconciles the two global system groups and returns their ids. */
export async function reconcileGlobalGroups(
  db: AuthzDb,
): Promise<{
  playerGroupId: string;
  platformAdminGroupId: string;
  grants: GrantCounts;
}> {
  const player = await ensureGroup(db, {
    establishmentId: null,
    slug: PLAYER_GROUP_SLUG,
    name: 'Jugador',
    systemKey: SYSTEM_KEY_PLAYER,
    scope: GroupScope.global,
  });
  const platformAdmin = await ensureGroup(db, {
    establishmentId: null,
    slug: PLATFORM_ADMIN_GROUP_SLUG,
    name: 'Administrador de plataforma',
    systemKey: SYSTEM_KEY_PLATFORM_ADMIN,
    scope: GroupScope.global,
  });

  const grants = emptyGrantCounts();
  addGrantCounts(
    grants,
    await reconcileGroupGrants(
      db,
      player.id,
      PLAYER_GRANT_CODES,
      PermissionScope.own,
    ),
  );
  addGrantCounts(
    grants,
    await reconcileGroupGrants(
      db,
      platformAdmin.id,
      PLATFORM_ADMIN_GRANT_CODES,
      PermissionScope.platform,
    ),
  );

  return {
    playerGroupId: player.id,
    platformAdminGroupId: platformAdmin.id,
    grants,
  };
}

interface TenantGroupDefinition {
  slug: string;
  name: string;
  systemKey: string;
  grantCodes: readonly PermissionCode[];
}

const TENANT_GROUPS: TenantGroupDefinition[] = [
  {
    slug: OWNER_GROUP_SLUG,
    name: 'Dueño de sede',
    systemKey: SYSTEM_KEY_OWNER,
    grantCodes: OWNER_GRANT_CODES,
  },
  {
    slug: STAFF_GROUP_SLUG,
    name: 'Staff',
    systemKey: SYSTEM_KEY_STAFF,
    grantCodes: STAFF_GRANT_CODES,
  },
];

/**
 * Reconciles `owner` and `staff` for one establishment. Used both when the
 * establishment is created and by the deploy backfill for existing tenants.
 */
export async function reconcileEstablishmentGroups(
  db: AuthzDb,
  establishmentId: string,
): Promise<GrantCounts> {
  const counts = emptyGrantCounts();

  for (const definition of TENANT_GROUPS) {
    const group = await ensureGroup(db, {
      establishmentId,
      slug: definition.slug,
      name: definition.name,
      systemKey: definition.systemKey,
      scope: GroupScope.establishment,
    });

    addGrantCounts(
      counts,
      await reconcileGroupGrants(
        db,
        group.id,
        definition.grantCodes,
        PermissionScope.establishment,
      ),
    );
  }

  return counts;
}

/**
 * Idempotent deploy task: catalogue, global groups and every tenant group.
 *
 * Run it before the API starts on a release that adds permission codes or
 * changes the grant arrays. It can run twice: the second run reports zeros.
 */
export async function reconcileAuthz(
  prisma: PrismaClient,
  options: { establishmentIds?: readonly string[] } = {},
): Promise<AuthzReconcileResult> {
  const global = await prisma.$transaction(async (tx) => {
    await upsertCatalogPermissions(tx);
    return reconcileGlobalGroups(tx);
  });

  const establishmentIds =
    options.establishmentIds ??
    (
      await prisma.establishment.findMany({
        select: { id: true },
        orderBy: { id: 'asc' },
      })
    ).map((establishment) => establishment.id);

  const tenantGrants = emptyGrantCounts();
  for (const establishmentId of establishmentIds) {
    const counts = await prisma.$transaction((tx) =>
      reconcileEstablishmentGroups(tx, establishmentId),
    );
    addGrantCounts(tenantGrants, counts);
  }

  return {
    permissions: PERMISSION_CATALOG.length,
    establishments: establishmentIds.length,
    playerGroupId: global.playerGroupId,
    platformAdminGroupId: global.platformAdminGroupId,
    globalGrants: global.grants,
    tenantGrants,
  };
}

/** Comprueba las concesiones de caja de todas las sedes, no solo el catálogo. */
export async function assertShiftGrants(db: AuthzDb): Promise<void> {
  const missing = (systemKey: string, code: PermissionCode) => ({
    securityGroups: {
      none: {
        systemKey,
        permissions: {
          some: { scope: PermissionScope.establishment, permission: { code } },
        },
      },
    },
  });
  const invalid = await db.establishment.findFirst({
    where: {
      OR: [
        missing(SYSTEM_KEY_STAFF, 'shift:close'),
        missing(SYSTEM_KEY_OWNER, 'shift:close'),
        missing(SYSTEM_KEY_OWNER, 'establishment:update'),
        {
          securityGroups: {
            some: {
              systemKey: SYSTEM_KEY_STAFF,
              permissions: { some: { permission: { code: { in: [
                'establishment:update', 'shift:open', 'shift:reopen', 'shift:reassign',
              ] } } } },
            },
          },
        },
      ],
    },
    select: { id: true },
  });
  if (invalid) throw new Error('Permisos de caja incompletos o excesivos en sede ' + invalid.id);
}
