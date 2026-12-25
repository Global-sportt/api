import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { CerbosClient } from '@/common/authz/cerbos.client';
import {
  buildGoldenMatrix,
  MATRIX_ROLES,
  type GoldenMatrixCell,
} from '@/common/authz/golden-matrix';
import {
  OWNER_GRANT_CODES,
  PERMISSION_CATALOG,
  PLAYER_GRANT_CODES,
  PLATFORM_ADMIN_GRANT_CODES,
  STAFF_GRANT_CODES,
  type PermissionCode,
} from '@/common/authz/permissions';
import { UI_ACTIONS } from '@/common/authz/ui-actions';

const OUTPUT_DIR = resolve(process.cwd(), 'contracts');
const CERBOS_URL = process.env.CERBOS_URL ?? 'http://127.0.0.1:3592';
const CHECK = process.argv.includes('--check');
const DETERMINISM = process.argv.includes('--determinism');

function main(): Promise<void> {
  return generate().then((artifacts) => {
    if (DETERMINISM) {
      return generate().then((second) => {
        assertEqual(artifacts, second, 'determinismo');
        return finish(artifacts);
      });
    }
    return finish(artifacts);
  });
}

async function generate(): Promise<Record<string, string>> {
  const catalog = canonicalJson(buildCatalog());
  const uiActions = canonicalJson(buildUiActions());
  const artifacts: Record<string, string> = {
    'permission-catalog.json': catalog,
    'ui-actions.json': uiActions,
  };

  const cerbos = new CerbosClient({ url: CERBOS_URL, timeoutMs: 5_000 });
  const matrix = await buildGoldenMatrix(
    (principal, resource, action) =>
      cerbos.check(principal, resource, action),
    hashPolicies(),
  );
  artifacts['golden-matrix.json'] = canonicalJson(sortMatrix(matrix));

  artifacts['checksums.txt'] = checksums(artifacts);
  return artifacts;
}

function checksums(artifacts: Record<string, string>): string {
  return `${Object.entries(artifacts)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(
      ([file, content]) =>
        `${createHash('sha256').update(content).digest('hex')}  ${file}`,
    )
    .join('\n')}\n`;
}

function buildCatalog() {
  const permissions = PERMISSION_CATALOG.map((permission) => ({
    code: permission.code,
    resource: permission.resource,
    action: permission.action,
    allowedScopes: [...permission.allowedScopes],
    sensitive: permission.isSensitive,
  })).sort((left, right) => left.code.localeCompare(right.code));

  const grants: Record<string, PermissionCode[]> = {
    player: sorted(PLAYER_GRANT_CODES),
    staff: sorted(STAFF_GRANT_CODES),
    owner: sorted(OWNER_GRANT_CODES),
    'platform-admin': sorted(PLATFORM_ADMIN_GRANT_CODES),
  };

  return {
    schemaVersion: 1,
    permissions,
    grants,
  };
}

function buildUiActions() {
  const actions = UI_ACTIONS.map((action) => ({
    id: action.id,
    resource: action.resource,
    action: action.action,
    permission: action.permission,
  })).sort((left, right) => left.id.localeCompare(right.id));

  for (const action of actions) {
    const definition = PERMISSION_CATALOG.find(
      (permission) => permission.code === action.permission,
    );
    if (!definition) {
      throw new Error(
        `Acción ${action.id}: ${action.permission} no está en el catálogo`,
      );
    }
    if (
      definition.resource !== action.resource ||
      definition.action !== action.action
    ) {
      throw new Error(
        `Acción ${action.id}: ${action.resource}/${action.action} no coincide con ${definition.resource}/${definition.action}`,
      );
    }
  }

  return { schemaVersion: 1, actions };
}

function sortMatrix(matrix: Awaited<ReturnType<typeof buildGoldenMatrix>>) {
  const actionRank: Map<string, number> = new Map(
    UI_ACTIONS.map((action, index) => [action.id, index]),
  );
  const roleRank: Map<string, number> = new Map(
    MATRIX_ROLES.map((role, index) => [role, index]),
  );
  const stateRank = (cell: GoldenMatrixCell) => {
    const states = [
      'none',
      'pending_payment',
      'pending_payment_card',
      'pending_payment_transfer',
      'pending_payment_expired',
      'confirmed',
      'checked_in',
      'completed',
      'cancelled',
      'expired',
      'no_show',
      'day-open',
      'day-closed',
      'day-reopened',
      'target-staff',
      'target-owner',
    ];
    return states.indexOf(cell.state);
  };

  return {
    ...matrix,
    cells: [...matrix.cells].sort(
      (left, right) =>
        (actionRank.get(left.action) ?? 0) -
          (actionRank.get(right.action) ?? 0) ||
        stateRank(left) - stateRank(right) ||
        (roleRank.get(left.role) ?? 0) - (roleRank.get(right.role) ?? 0),
    ),
  };
}

function hashPolicies(): string {
  const directory = resolve(process.cwd(), 'cerbos/policies');
  const files = readdirSync(directory)
    .filter((file) => file.endsWith('.yaml') || file.endsWith('.yml'))
    .sort();
  const hash = createHash('sha256');

  for (const file of files) {
    hash.update(file);
    hash.update('\0');
    // Git puede entregar CRLF en Windows y LF en CI para la misma política.
    hash.update(readFileSync(join(directory, file), 'utf8').replace(/\r\n/g, '\n'));
    hash.update('\0');
  }

  return `sha256:${hash.digest('hex')}`;
}

function canonicalJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function sorted(codes: readonly PermissionCode[]): PermissionCode[] {
  return [...codes].sort((left, right) => left.localeCompare(right));
}

function finish(artifacts: Record<string, string>): void {
  if (CHECK) {
    let stale = false;
    for (const [file, content] of Object.entries(artifacts)) {
      const path = join(OUTPUT_DIR, file);
      const current = readFileSafe(path);
      if (current !== content) {
        stale = true;
        console.error(`[stale] contracts/${file}`);
      }
    }
    if (stale) {
      console.error(
        'Contratos desactualizados. Ejecuta `npm run authz:contracts` y revisa el diff.',
      );
      process.exitCode = 1;
      return;
    }
    console.log('Contratos de autorización OK.');
    return;
  }

  mkdirSync(OUTPUT_DIR, { recursive: true });
  for (const [file, content] of Object.entries(artifacts)) {
    writeFileSync(join(OUTPUT_DIR, file), content, 'utf8');
    console.log(`[write] contracts/${file}`);
  }
}

function readFileSafe(path: string): string | null {
  try {
    return readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
  } catch {
    return null;
  }
}

function assertEqual(
  left: Record<string, string>,
  right: Record<string, string>,
  label: string,
): void {
  for (const file of new Set([...Object.keys(left), ...Object.keys(right)])) {
    if (left[file] !== right[file]) {
      throw new Error(`Salida no determinista en ${file} (${label})`);
    }
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
