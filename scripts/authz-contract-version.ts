import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

type Bump = 'major' | 'minor' | 'patch';

interface CatalogPermission {
  code: string;
  resource: string;
  action: string;
  allowedScopes: string[];
  sensitive: boolean;
}

interface Catalog {
  permissions: CatalogPermission[];
}

interface UiActions {
  actions: Array<{
    id: string;
    resource: string;
    action: string;
    permission: string;
  }>;
}

interface ContractVersion {
  lastStable: string;
  bump: Bump;
  version: string;
  nextVersion: string;
}

const TAG_PREFIX = 'authz-contracts-v';
const CONTRACTS_DIR = resolve(process.cwd(), 'contracts');
const WRITE = process.argv.includes('--write');
const NEXT = process.argv.includes('--next');
const CHECK = process.argv.includes('--check');
const JSON_OUTPUT = process.argv.includes('--json');

function main(): void {
  const lastStable = lastStableVersion();
  const bump = classifyBump(lastStable);
  const version = increment(lastStable, bump);
  const nextVersion = NEXT
    ? `${version}-next.${process.env.GITHUB_RUN_NUMBER ?? '0'}`
    : version;
  const result: ContractVersion = {
    lastStable,
    bump,
    version,
    nextVersion,
  };

  if (CHECK) {
    const packageJson = readPackageJson();
    const expected = NEXT ? nextVersion : version;
    if (packageJson.version !== expected) {
      console.error(
        `contracts/package.json está en ${String(packageJson.version)}; corresponde ${expected} (${bump}).`,
      );
      process.exitCode = 1;
      return;
    }
  }

  if (WRITE) {
    const packageJson = readPackageJson();
    packageJson.version = NEXT ? nextVersion : version;
    writeFileSync(
      join(CONTRACTS_DIR, 'package.json'),
      `${JSON.stringify(packageJson, null, 2)}\n`,
      'utf8',
    );
  }

  if (JSON_OUTPUT) {
    console.log(JSON.stringify(result));
    return;
  }

  console.log(
    `Última estable: ${lastStable}; bump ${bump}; versión ${version}; publicar ${nextVersion}`,
  );
}

function lastStableVersion(): string {
  const tags = execFileSync('git', ['tag', '--list', `${TAG_PREFIX}*`], {
    encoding: 'utf8',
  })
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((tag) => tag.slice(TAG_PREFIX.length))
    .filter((version) => /^\d+\.\d+\.\d+$/.test(version))
    .sort(compareSemver);

  return tags.at(-1) ?? '0.0.0';
}

function classifyBump(lastStable: string): Bump {
  if (lastStable === '0.0.0') return 'minor';

  const tag = `${TAG_PREFIX}${lastStable}`;
  const previousCatalog = readFromTag<Catalog>(
    tag,
    'contracts/permission-catalog.json',
  );
  const previousActions = readFromTag<UiActions>(
    tag,
    'contracts/ui-actions.json',
  );
  const currentCatalog = readJson<Catalog>(
    join(CONTRACTS_DIR, 'permission-catalog.json'),
  );
  const currentActions = readJson<UiActions>(
    join(CONTRACTS_DIR, 'ui-actions.json'),
  );

  if (!previousCatalog || !previousActions) return 'major';

  const previousByCode = new Map(
    previousCatalog.permissions.map((permission) => [
      permission.code,
      permission,
    ]),
  );
  const currentByCode = new Map(
    currentCatalog.permissions.map((permission) => [
      permission.code,
      permission,
    ]),
  );

  let hasAdditions = false;

  for (const [code, permission] of previousByCode) {
    const next = currentByCode.get(code);
    if (!next) return 'major';
    if (JSON.stringify(permission) !== JSON.stringify(next)) return 'major';
  }

  if (currentByCode.size > previousByCode.size) hasAdditions = true;

  const previousById = new Map(
    previousActions.actions.map((action) => [action.id, action]),
  );
  const currentById = new Map(
    currentActions.actions.map((action) => [action.id, action]),
  );

  for (const [id, action] of previousById) {
    const next = currentById.get(id);
    if (!next) return 'major';
    if (JSON.stringify(action) !== JSON.stringify(next)) return 'major';
  }

  if (currentById.size > previousById.size) hasAdditions = true;

  return hasAdditions ? 'minor' : 'patch';
}

function increment(version: string, bump: Bump): string {
  const [major = 0, minor = 0, patch = 0] = version
    .split('.')
    .map((part) => Number(part));

  if (bump === 'major') return `${major + 1}.0.0`;
  if (bump === 'minor') return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

function compareSemver(left: string, right: string): number {
  const leftParts = left.split('.').map(Number);
  const rightParts = right.split('.').map(Number);
  for (let index = 0; index < 3; index += 1) {
    const difference = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

function readFromTag<T>(tag: string, path: string): T | null {
  try {
    const content = execFileSync('git', ['show', `${tag}:${path}`], {
      encoding: 'utf8',
    });
    return JSON.parse(content) as T;
  } catch {
    return null;
  }
}

function readPackageJson(): { version: string; [key: string]: unknown } {
  return readJson(join(CONTRACTS_DIR, 'package.json'));
}

main();
