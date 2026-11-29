import {
  PERMISSION_CATALOG,
  type PermissionCode,
  type PermissionDefinition,
} from './permissions';

/**
 * Single source of truth for the Cerbos resource policies.
 *
 * Every rule is the same three-branch expression over the permission map; the
 * branches come from `allowedScopes`, so a catalog change cannot leave the
 * YAML behind. `scripts/generate-authz-artifacts.ts` writes the files and CI
 * fails when the committed copy differs.
 */
export interface GeneratedPolicyFile {
  filename: string;
  resource: string;
  content: string;
}

type Scope = 'own' | 'establishment' | 'platform';

function rule(permission: PermissionDefinition): string {
  if (permission.code === 'user:block') {
    return userBlockRule(permission);
  }

  const code = permission.code as PermissionCode;
  const scopes = new Set<Scope>(permission.allowedScopes as readonly Scope[]);
  const lines = [
    `    - actions: ["${permission.action}"]`,
    '      effect: EFFECT_ALLOW',
    '      roles: ["authenticated"]',
    '      condition:',
    '        match:',
    '          expr: |',
    '            has(request.principal.attr.permissions) &&',
    `            "${code}" in request.principal.attr.permissions &&`,
  ];

  if (scopes.size === 1 && scopes.has('platform')) {
    lines.push(
      `            request.principal.attr.permissions["${code}"] == "platform"`,
    );
    return lines.join('\n');
  }

  const branches: string[] = [
    `              request.principal.attr.permissions["${code}"] == "platform"`,
  ];

  if (scopes.has('establishment')) {
    branches.push(
      [
        '              (',
        `                request.principal.attr.permissions["${code}"] == "establishment" &&`,
        '                has(request.principal.attr.establishmentId) &&',
        '                has(request.resource.attr.establishmentId) &&',
        '                request.principal.attr.establishmentId == request.resource.attr.establishmentId',
        '              )',
      ].join('\n'),
    );
  }

  if (scopes.has('own')) {
    branches.push(
      [
        '              (',
        `                request.principal.attr.permissions["${code}"] == "own" &&`,
        '                has(request.resource.attr.playerId) &&',
        '                request.principal.id == request.resource.attr.playerId',
        '              )',
      ].join('\n'),
    );
  }

  lines.push('            (', branches.join(' ||\n'), '            )');
  return lines.join('\n');
}

/**
 * `user:block` is the only policy whose establishment branch is not just the
 * tenant equality: the target must be staff and must not be an owner. That is
 * a business rule, not a projection of `allowedScopes`, so it has an explicit
 * template here. Without it a generic regeneration would silently allow
 * owner→owner again.
 */
function userBlockRule(permission: PermissionDefinition): string {
  return [
    `    - actions: ["${permission.action}"]`,
    '      effect: EFFECT_ALLOW',
    '      roles: ["authenticated"]',
    '      condition:',
    '        match:',
    '          expr: |',
    '            has(request.principal.attr.permissions) &&',
    '            "user:block" in request.principal.attr.permissions &&',
    '            (',
    '              request.principal.attr.permissions["user:block"] == "platform" ||',
    '              (',
    '                request.principal.attr.permissions["user:block"] == "establishment" &&',
    '                has(request.principal.attr.establishmentId) &&',
    '                request.principal.attr.establishmentId != null &&',
    '                has(request.resource.attr.establishmentId) &&',
    '                request.principal.attr.establishmentId == request.resource.attr.establishmentId &&',
    '                has(request.resource.attr.targetIsStaff) &&',
    '                request.resource.attr.targetIsStaff == true &&',
    '                has(request.resource.attr.targetIsOwner) &&',
    '                request.resource.attr.targetIsOwner == false',
    '              )',
    '            )',
  ].join('\n');
}

export function renderPolicyFiles(): GeneratedPolicyFile[] {
  const byResource = new Map<string, PermissionDefinition[]>();

  for (const permission of PERMISSION_CATALOG) {
    const current = byResource.get(permission.resource) ?? [];
    byResource.set(permission.resource, [...current, permission]);
  }

  return [...byResource.entries()].map(([resource, permissions]) => ({
    filename: `${resource}.yaml`,
    resource,
    content: [
      '---',
      'apiVersion: "api.cerbos.dev/v1"',
      'resourcePolicy:',
      '  version: "default"',
      `  resource: "${resource}"`,
      '  rules:',
      ...permissions.map(rule),
      '',
    ].join('\n'),
  }));
}

/**
 * Branches the policy actually implements for a permission. Used by the
 * contract test to compare the generated text with `allowedScopes`.
 */
export function policyBranches(content: string, code: PermissionCode): Set<Scope> {
  const marker = `request.principal.attr.permissions["${code}"] == `;
  const found = new Set<Scope>();

  for (const scope of ['own', 'establishment', 'platform'] as const) {
    if (content.includes(`${marker}"${scope}"`)) found.add(scope);
  }

  return found;
}
