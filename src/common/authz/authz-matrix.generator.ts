import {
  OWNER_GRANT_CODES,
  PERMISSION_CATALOG,
  PLATFORM_ADMIN_GRANT_CODES,
  PLAYER_GRANT_CODES,
  STAFF_GRANT_CODES,
  type PermissionCode,
} from './permissions';

type Scope = 'own' | 'establishment' | 'platform';

interface MatrixGroup {
  slug: string;
  label: string;
  scope: Scope;
  codes: readonly PermissionCode[];
}

const GROUPS: readonly MatrixGroup[] = [
  {
    slug: 'player',
    label: 'Jugador',
    scope: 'own',
    codes: PLAYER_GRANT_CODES,
  },
  {
    slug: 'platform-admin',
    label: 'Platform admin',
    scope: 'platform',
    codes: PLATFORM_ADMIN_GRANT_CODES,
  },
  {
    slug: 'owner',
    label: 'Dueño',
    scope: 'establishment',
    codes: OWNER_GRANT_CODES,
  },
  {
    slug: 'staff',
    label: 'Staff',
    scope: 'establishment',
    codes: STAFF_GRANT_CODES,
  },
];

export interface MatrixCounts {
  permissions: number;
  policies: number;
  grants: number;
  connections: number;
}

function scopeFor(group: MatrixGroup, code: PermissionCode): Scope | null {
  return new Set(group.codes).has(code) ? group.scope : null;
}

export function matrixCounts(): MatrixCounts {
  const policies = new Set(PERMISSION_CATALOG.map((row) => row.resource));
  const connections = GROUPS.reduce((total, group) => {
    const resources = new Set(
      group.codes.map(
        (code) =>
          PERMISSION_CATALOG.find((row) => row.code === code)?.resource ?? code,
      ),
    );
    return total + resources.size;
  }, 0);

  return {
    permissions: PERMISSION_CATALOG.length,
    policies: policies.size,
    grants: GROUPS.reduce((total, group) => total + group.codes.length, 0),
    connections,
  };
}

export function renderMatrixMarkdown(): string {
  const counts = matrixCounts();
  const header = `| Permiso | ${GROUPS.map((group) => group.label).join(' | ')} |`;
  const divider = `|---|${GROUPS.map(() => '---').join('|')}|`;
  const rows = PERMISSION_CATALOG.map((permission) => {
    const cells = GROUPS.map(
      (group) => scopeFor(group, permission.code) ?? '—',
    );
    return `| \`${permission.code}\` | ${cells.join(' | ')} |`;
  });

  return [
    '# Matriz de autorización',
    '',
    'Generado desde `PERMISSION_CATALOG` y los arrays de concesiones. No editar a mano:',
    '`npm run authz:artifacts` lo regenera y CI falla si el archivo commiteado difiere.',
    '',
    `- Permisos: **${counts.permissions}**`,
    `- Políticas: **${counts.policies}**`,
    `- Concesiones: **${counts.grants}**`,
    `- Conexiones grupo→recurso: **${counts.connections}**`,
    '',
    header,
    divider,
    ...rows,
    '',
    'Valores: `own`, `establishment`, `platform`; `—` significa que el grupo no tiene la concesión.',
    '',
  ].join('\n');
}

export function renderMatrixHtml(): string {
  const counts = matrixCounts();
  const badge = (scope: Scope | null) => {
    if (!scope) return '<span class="none">—</span>';
    return `<span class="badge ${scope}">${scope}</span>`;
  };

  const rows = PERMISSION_CATALOG.map((permission) => {
    const cells = GROUPS.map(
      (group) =>
        `<td>${badge(scopeFor(group, permission.code))}</td>`,
    ).join('');
    return `<tr><td class="perm">${permission.code}</td>${cells}</tr>`;
  }).join('\n');

  const cards = [
    ['Permisos', counts.permissions],
    ['Políticas', counts.policies],
    ['Concesiones', counts.grants],
    ['Conexiones', counts.connections],
  ]
    .map(
      ([label, value]) =>
        `<div class="card"><span class="value">${value}</span><span class="label">${label}</span></div>`,
    )
    .join('\n');

  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<title>Matriz de autorización</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 32px; background: #0d1117; color: #e6edf3; font: 14px/1.4 ui-sans-serif, system-ui, sans-serif; }
  h1 { margin: 0 0 4px; font-size: 22px; }
  p.sub { margin: 0 0 24px; color: #8b949e; }
  .cards { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin-bottom: 24px; }
  .card { background: #161b22; border: 1px solid #30363d; border-radius: 12px; padding: 16px; display: flex; flex-direction: column; gap: 4px; }
  .card .value { font-size: 28px; font-weight: 700; }
  .card .label { color: #8b949e; font-size: 12px; text-transform: uppercase; letter-spacing: .08em; }
  table { width: 100%; border-collapse: collapse; background: #161b22; border: 1px solid #30363d; border-radius: 12px; overflow: hidden; }
  th, td { padding: 8px 12px; text-align: left; border-bottom: 1px solid #21262d; }
  th { background: #1f242c; color: #8b949e; font-size: 12px; text-transform: uppercase; letter-spacing: .06em; }
  tr:last-child td { border-bottom: 0; }
  .perm { font-family: ui-monospace, SFMono-Regular, monospace; font-size: 12px; }
  .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; }
  .badge.own { background: #1f6feb33; color: #79c0ff; }
  .badge.establishment { background: #23863633; color: #7ee787; }
  .badge.platform { background: #8957e533; color: #d2a8ff; }
  .none { color: #484f58; }
</style>
</head>
<body>
<h1>Matriz de autorización</h1>
<p class="sub">Generado desde <code>PERMISSION_CATALOG</code> y los arrays de concesiones. No editar a mano.</p>
<div class="cards">
${cards}
</div>
<table>
<thead><tr><th>Permiso</th>${GROUPS.map((group) => `<th>${group.label}</th>`).join('')}</tr></thead>
<tbody>
${rows}
</tbody>
</table>
</body>
</html>
`;
}
