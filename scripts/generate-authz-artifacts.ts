import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { renderPolicyFiles } from '../src/common/authz/cerbos-policy.generator';
import {
  renderMatrixHtml,
  renderMatrixMarkdown,
} from '../src/common/authz/authz-matrix.generator';

/**
 * Generates the Cerbos policies and the authorization matrix from
 * `PERMISSION_CATALOG`.
 *
 *   npm run authz:artifacts         writes the artifacts
 *   npm run authz:artifacts:check   exits 1 if the committed copy differs
 *
 * CI runs the check, so adding a permission without regenerating fails.
 */
const ROOT = join(__dirname, '..');
const POLICY_DIRECTORY = join(ROOT, 'cerbos', 'policies');
const AUTHZ_DOCS = join(ROOT, 'docs', 'authz');
const checkOnly = process.argv.includes('--check');
const mismatches: string[] = [];

function sync(path: string, content: string): void {
  if (checkOnly) {
    const current = existsSync(path) ? readFileSync(path, 'utf8') : '';
    if (current !== content) mismatches.push(path);
    return;
  }

  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

const policies = renderPolicyFiles();
for (const policy of policies) {
  sync(join(POLICY_DIRECTORY, policy.filename), policy.content);
}

const expected = new Set(policies.map((policy) => policy.filename));
if (existsSync(POLICY_DIRECTORY)) {
  for (const filename of readdirSync(POLICY_DIRECTORY)) {
    if (!filename.endsWith('.yaml') || expected.has(filename)) continue;
    const path = join(POLICY_DIRECTORY, filename);
    if (checkOnly) {
      mismatches.push(path);
    } else {
      unlinkSync(path);
    }
  }
}

sync(join(AUTHZ_DOCS, 'matrix.md'), renderMatrixMarkdown());
sync(join(AUTHZ_DOCS, 'matrix.html'), renderMatrixHtml());

if (checkOnly && mismatches.length > 0) {
  console.error(
    [
      'Los artefactos de autorización no coinciden con PERMISSION_CATALOG:',
      ...mismatches.map((path) => `  - ${path.slice(ROOT.length + 1)}`),
      'Ejecuta "npm run authz:artifacts" y commitea el resultado.',
    ].join('\n'),
  );
  process.exitCode = 1;
} else if (!checkOnly) {
  console.log(
    `Artefactos actualizados: ${policies.length} políticas, matriz Markdown y HTML.`,
  );
}
