import { Prisma } from '@prisma/client';
import { PERMISSION_CATALOG } from './permissions';

interface PermissionRow {
  code: string;
  resource: string;
  action: string;
  allowedScopes: readonly string[];
  isSensitive: boolean;
}

/**
 * Differences between the database catalogue and `PERMISSION_CATALOG`.
 *
 * Order is normalized for `allowedScopes`: PostgreSQL keeps the array order
 * it was written with and the catalogue is the only source of truth for the
 * set, not for the storage order.
 */
export function diffPermissionCatalog(rows: PermissionRow[]): string[] {
  const byCode = new Map(rows.map((row) => [row.code, row]));
  const catalogCodes = new Set<string>(
    PERMISSION_CATALOG.map((row) => row.code),
  );
  const differences: string[] = [];

  for (const expected of PERMISSION_CATALOG) {
    const actual = byCode.get(expected.code);
    if (!actual) {
      differences.push(`falta en la base: ${expected.code}`);
      continue;
    }

    if (
      actual.resource !== expected.resource ||
      actual.action !== expected.action
    ) {
      differences.push(
        `campos distintos en ${expected.code}: base ${actual.resource}:${actual.action}, catálogo ${expected.resource}:${expected.action}`,
      );
    }

    if (actual.isSensitive !== expected.isSensitive) {
      differences.push(
        `isSensitive distinto en ${expected.code}: base ${actual.isSensitive}, catálogo ${expected.isSensitive}`,
      );
    }

    const actualScopes = [...actual.allowedScopes].sort().join(',');
    const expectedScopes = [...expected.allowedScopes].sort().join(',');
    if (actualScopes !== expectedScopes) {
      differences.push(
        `allowedScopes distintos en ${expected.code}: base [${actualScopes}], catálogo [${expectedScopes}]`,
      );
    }
  }

  for (const row of rows) {
    if (!catalogCodes.has(row.code)) {
      differences.push(`sobra en la base: ${row.code}`);
    }
  }

  return differences;
}

/**
 * Preflight used at startup and by `npm run authz:check`.
 *
 * A missing or stale row is a deploy problem, not a request problem: failing
 * here is actionable, while failing later inside establishment creation
 * ("Falta el permiso …") is not.
 */
export async function assertCatalogMatches(db: Prisma.TransactionClient): Promise<void> {
  const rows = await db.permission.findMany({
    select: {
      code: true,
      resource: true,
      action: true,
      allowedScopes: true,
      isSensitive: true,
    },
    orderBy: { code: 'asc' },
  });

  const differences = diffPermissionCatalog(rows);
  if (differences.length === 0) return;

  throw new Error(
    [
      'El catálogo de permisos de la base no coincide con PERMISSION_CATALOG.',
      ...differences.map((difference) => `  - ${difference}`),
      'Ejecuta "npm run authz:reconcile" y reinicia la API.',
    ].join('\n'),
  );
}
