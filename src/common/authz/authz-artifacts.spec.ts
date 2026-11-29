import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  policyBranches,
  renderPolicyFiles,
} from './cerbos-policy.generator';
import {
  renderMatrixHtml,
  renderMatrixMarkdown,
} from './authz-matrix.generator';
import { PERMISSION_CATALOG } from './permissions';

const ROOT = join(__dirname, '..', '..', '..');
const POLICY_DIRECTORY = join(ROOT, 'cerbos', 'policies');
const AUTHZ_DOCS = join(ROOT, 'docs', 'authz');

function read(path: string): string {
  return readFileSync(path, 'utf8');
}

describe('artefactos de autorización generados', () => {
  const policies = renderPolicyFiles();
  const byResource = new Map(policies.map((policy) => [policy.resource, policy]));

  it('cada política commiteada coincide con la generada desde el catálogo', () => {
    for (const policy of policies) {
      expect(read(join(POLICY_DIRECTORY, policy.filename))).toBe(
        policy.content,
      );
    }
  });

  it('no hay políticas YAML fuera del catálogo', () => {
    const expected = new Set(policies.map((policy) => policy.filename));
    const actual = readdirSync(POLICY_DIRECTORY).filter((file) =>
      file.endsWith('.yaml'),
    );

    expect(actual.sort()).toEqual([...expected].sort());
  });

  it('hay una regla por permiso y las ramas coinciden con allowedScopes', () => {
    expect(PERMISSION_CATALOG).toHaveLength(24);
    expect(policies).toHaveLength(9);

    for (const permission of PERMISSION_CATALOG) {
      const policy = byResource.get(permission.resource);
      expect(policy).toBeDefined();

      const branches = policyBranches(policy!.content, permission.code);
      expect([...branches].sort()).toEqual(
        [...permission.allowedScopes].sort(),
      );

      // La acción aparece exactamente una vez en su política.
      const occurrences = policy!.content
        .split('\n')
        .filter((line) => line.startsWith(`    - actions: ["${permission.action}"]`))
        .length;
      expect(occurrences).toBe(1);
    }
  });

  it('la plantilla de user:block conserva la regla de objetivo', () => {
    const policy = byResource.get('user');
    expect(policy).toBeDefined();
    expect(policy!.content).toContain(
      'has(request.resource.attr.targetIsStaff)',
    );
    expect(policy!.content).toContain(
      'request.resource.attr.targetIsStaff == true',
    );
    expect(policy!.content).toContain(
      'request.resource.attr.targetIsOwner == false',
    );
  });

  it('la matriz Markdown y el HTML commiteados coinciden con el generador', () => {
    expect(read(join(AUTHZ_DOCS, 'matrix.md'))).toBe(renderMatrixMarkdown());
    expect(read(join(AUTHZ_DOCS, 'matrix.html'))).toBe(renderMatrixHtml());
  });
});
