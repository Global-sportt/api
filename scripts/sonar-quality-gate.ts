#!/usr/bin/env ts-node
/**
 * Quality gate de SonarCloud como código.
 *
 * Crea o actualiza la gate del proyecto a partir de `SONAR_GATE_CONDITIONS`,
 * la asigna al proyecto y verifica el resultado leyendo la API. Es idempotente:
 * se puede correr las veces que haga falta y solo cambia lo que difiere.
 *
 * Uso:
 *   SONAR_TOKEN=... npx ts-node scripts/sonar-quality-gate.ts           # aplica
 *   SONAR_TOKEN=... npx ts-node scripts/sonar-quality-gate.ts --check   # solo verifica
 *   npx ts-node scripts/sonar-quality-gate.ts --plan                    # sin red
 *
 * Variables opcionales: SONAR_ORGANIZATION, SONAR_PROJECT_KEY, SONAR_GATE_NAME,
 * SONAR_HOST_URL.
 *
 * El token necesita el permiso «Administer Quality Gates» de la organización.
 * Un token de análisis de proyecto no sirve para crear ni asignar gates.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

type ConditionOperator = 'LT' | 'GT';

interface GateCondition {
  metric: string;
  op: ConditionOperator;
  error: string;
}

interface SonarCondition extends GateCondition {
  id: string;
}

interface SonarGate {
  id: number;
  name: string;
  isBuiltIn: boolean;
  conditions?: SonarCondition[];
}

/**
 * Política medida en docs/quality-gate.md. Solo condiciones sobre código
 * nuevo: en un análisis de PR Sonar únicamente evalúa esas.
 */
export const SONAR_GATE_CONDITIONS: readonly GateCondition[] = [
  { metric: 'new_coverage', op: 'LT', error: '80' },
  { metric: 'new_branch_coverage', op: 'LT', error: '70' },
  { metric: 'new_duplicated_lines_density', op: 'GT', error: '3' },
  { metric: 'new_security_hotspots_reviewed', op: 'LT', error: '100' },
  { metric: 'new_security_rating', op: 'GT', error: '1' },
  { metric: 'new_reliability_rating', op: 'GT', error: '1' },
  { metric: 'new_maintainability_rating', op: 'GT', error: '1' },
];

const SONAR_HOST = process.env.SONAR_HOST_URL ?? 'https://sonarcloud.io';
const ORGANIZATION = process.env.SONAR_ORGANIZATION ?? 'global-sportt';
const PROJECT_KEY = process.env.SONAR_PROJECT_KEY ?? readProjectKey();
const GATE_NAME = process.env.SONAR_GATE_NAME ?? 'Reservas way';
const BASE_GATE_NAME = 'Sonar way';

class SonarApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
    message: string,
  ) {
    super(message);
  }
}

function readProjectKey(): string {
  const properties = readFileSync(
    join(__dirname, '..', 'sonar-project.properties'),
    'utf8',
  );
  const match = properties.match(/^sonar\.projectKey=(.+)$/m);
  if (!match) {
    throw new Error('sonar.projectKey no está en sonar-project.properties');
  }
  return match[1].trim();
}

function token(): string {
  const value = process.env.SONAR_TOKEN?.trim();
  if (!value) {
    throw new Error(
      'Falta SONAR_TOKEN. Genera un User Token con permiso «Administer Quality Gates».',
    );
  }
  return value;
}

async function api<T>(
  path: string,
  init: { method?: 'GET' | 'POST'; query?: Record<string, string | number> } = {},
): Promise<T> {
  const url = new URL(path, SONAR_HOST);
  for (const [key, value] of Object.entries(init.query ?? {})) {
    url.searchParams.set(key, String(value));
  }
  const response = await fetch(url, {
    method: init.method ?? 'GET',
    headers: {
      Authorization: `Basic ${Buffer.from(`${token()}:`).toString('base64')}`,
    },
  });
  const body = await response.text();
  if (!response.ok) {
    throw new SonarApiError(
      response.status,
      body,
      `${init.method ?? 'GET'} ${path} respondió ${response.status}: ${body.slice(0, 300)}`,
    );
  }
  return (body ? JSON.parse(body) : {}) as T;
}

async function findGate(): Promise<SonarGate | undefined> {
  const response = await api<{ qualitygates: SonarGate[] }>(
    'api/qualitygates/list',
    { query: { organization: ORGANIZATION } },
  );
  return response.qualitygates.find((gate) => gate.name === GATE_NAME);
}

async function showGate(id: number): Promise<SonarGate> {
  return api<SonarGate>('api/qualitygates/show', {
    query: { id, organization: ORGANIZATION },
  });
}

function conditionKey(condition: GateCondition): string {
  return `${condition.metric}|${condition.op}|${condition.error}`;
}

export function diffConditions(
  current: readonly GateCondition[],
  desired: readonly GateCondition[],
): {
  toCreate: GateCondition[];
  toUpdate: { condition: SonarCondition; target: GateCondition }[];
  toDelete: string[];
} {
  const desiredByMetric = new Map(desired.map((item) => [item.metric, item]));
  const currentByMetric = new Map(
    (current as SonarCondition[]).map((item) => [item.metric, item]),
  );

  const toCreate = desired.filter((item) => !currentByMetric.has(item.metric));
  const toUpdate: { condition: SonarCondition; target: GateCondition }[] = [];
  for (const target of desired) {
    const existing = currentByMetric.get(target.metric);
    if (existing && conditionKey(existing) !== conditionKey(target)) {
      toUpdate.push({ condition: existing, target });
    }
  }
  const toDelete = (current as SonarCondition[])
    .filter((item) => !desiredByMetric.has(item.metric))
    .map((item) => item.id);

  return { toCreate, toUpdate, toDelete };
}

async function findBaseGate(): Promise<SonarGate> {
  const response = await api<{ qualitygates: SonarGate[] }>(
    'api/qualitygates/list',
    { query: { organization: ORGANIZATION } },
  );
  const source = response.qualitygates.find(
    (gate) => gate.name === BASE_GATE_NAME,
  );
  if (!source) throw new Error(`No existe la gate base «${BASE_GATE_NAME}».`);
  return source;
}

async function ensureGate(): Promise<SonarGate> {
  const existing = await findGate();
  if (existing) return existing;

  const source = await findBaseGate();
  try {
    await api('api/qualitygates/copy', {
      method: 'POST',
      query: { id: source.id, name: GATE_NAME, organization: ORGANIZATION },
    });
  } catch (error) {
    if (
      error instanceof SonarApiError &&
      (error.status === 403 || error.status === 400)
    ) {
      throw new Error(
        `La organización no permite crear quality gates propias (${error.status}). ` +
          'El plan debe incluir «Custom quality gates»; alternativa y estado actual en docs/quality-gate.md.',
      );
    }
    throw error;
  }

  const created = await findGate();
  if (!created) {
    throw new Error(`La gate «${GATE_NAME}» no aparece tras crearla.`);
  }
  return created;
}

async function syncConditions(gate: SonarGate): Promise<void> {
  const current = await showGate(gate.id);
  const { toCreate, toUpdate, toDelete } = diffConditions(
    current.conditions ?? [],
    SONAR_GATE_CONDITIONS,
  );

  for (const id of toDelete) {
    await api('api/qualitygates/delete_condition', {
      method: 'POST',
      query: { id, organization: ORGANIZATION },
    });
  }
  for (const target of toCreate) {
    await api('api/qualitygates/create_condition', {
      method: 'POST',
      query: {
        gateId: gate.id,
        metric: target.metric,
        op: target.op,
        error: target.error,
        organization: ORGANIZATION,
      },
    });
  }
  for (const { condition, target } of toUpdate) {
    await api('api/qualitygates/update_condition', {
      method: 'POST',
      query: {
        id: condition.id,
        metric: target.metric,
        op: target.op,
        error: target.error,
        organization: ORGANIZATION,
      },
    });
  }
}

async function assign(gate: SonarGate): Promise<void> {
  try {
    await api('api/qualitygates/select', {
      method: 'POST',
      query: {
        gateId: gate.id,
        projectKey: PROJECT_KEY,
        organization: ORGANIZATION,
      },
    });
  } catch (error) {
    if (
      error instanceof SonarApiError &&
      error.status === 403 &&
      /not allowed to modify Quality gates/i.test(error.body)
    ) {
      throw new Error(
        `El plan de SonarCloud no permite asignar gates personalizadas (403). ` +
          `La gate «${GATE_NAME}» quedó definida con ` +
          `${SONAR_GATE_CONDITIONS.length} condiciones, pero ${PROJECT_KEY} sigue ` +
          'con «Sonar way». Alternativa y estado actual en docs/quality-gate.md.',
      );
    }
    throw error;
  }
}

async function verify(): Promise<{ gate: string; conditions: number }> {
  const assigned = await api<{ qualityGate: SonarGate }>(
    'api/qualitygates/get_by_project',
    { query: { project: PROJECT_KEY, organization: ORGANIZATION } },
  );
  if (assigned.qualityGate.name !== GATE_NAME) {
    throw new Error(
      `El proyecto usa «${assigned.qualityGate.name}», se esperaba «${GATE_NAME}».`,
    );
  }

  const gate = await showGate(assigned.qualityGate.id);
  const { toCreate, toUpdate, toDelete } = diffConditions(
    gate.conditions ?? [],
    SONAR_GATE_CONDITIONS,
  );
  if (toCreate.length || toUpdate.length || toDelete.length) {
    throw new Error(
      `La gate «${GATE_NAME}» difiere de la política: ` +
        `${toCreate.length} por crear, ${toUpdate.length} por actualizar, ${toDelete.length} por borrar.`,
    );
  }
  return { gate: gate.name, conditions: (gate.conditions ?? []).length };
}

interface Measure {
  metric: string;
  periods?: { value: string }[];
}

interface MeasuresResponse {
  component: { measures?: Measure[] };
}

/**
 * Evalúa la política sobre un PR ya analizado usando las medidas de Sonar.
 * Es la alternativa ejecutable cuando el plan no permite asignar la gate:
 * las mismas siete condiciones, leídas por API.
 */
async function auditPullRequest(pullRequest: string): Promise<void> {
  const metricKeys = [
    ...SONAR_GATE_CONDITIONS.map((condition) => condition.metric),
    'new_lines_to_cover',
  ].join(',');
  const response = await api<MeasuresResponse>('api/measures/component', {
    query: {
      component: PROJECT_KEY,
      pullRequest,
      metricKeys,
    },
  });

  const values = new Map<string, number>();
  for (const measure of response.component.measures ?? []) {
    const raw = measure.periods?.[0]?.value;
    if (raw !== undefined) values.set(measure.metric, Number(raw));
  }

  const linesToCover = values.get('new_lines_to_cover') ?? 0;
  const hasNewCode = linesToCover > 0;
  const fudgeFactor = hasNewCode && linesToCover < 20;
  const lineConditions = new Set([
    'new_coverage',
    'new_branch_coverage',
    'new_duplicated_lines_density',
  ]);
  let failures = 0;
  let notApplicable = 0;

  console.log(`PR #${pullRequest} en ${PROJECT_KEY}`);
  if (!hasNewCode) {
    console.log(
      '  Sin líneas nuevas que analizar (solo docs/scripts): las condiciones de ' +
        'cobertura y duplicación quedan N/A, no son incumplimientos.',
    );
  }
  for (const condition of SONAR_GATE_CONDITIONS) {
    if ((!hasNewCode || fudgeFactor) && lineConditions.has(condition.metric)) {
      console.log(
        `  N/A   ${condition.metric} ` +
          `(${hasNewCode ? 'menos de 20 líneas nuevas' : 'sin código nuevo analizable'})`,
      );
      notApplicable += 1;
      continue;
    }

    const actual = values.get(condition.metric);
    if (actual === undefined) {
      // Sonar omite la medida cuando no aplica. Solo es un problema si el PR
      // sí tiene líneas nuevas: ahí la ausencia de cobertura indica que el
      // análisis no se completó, no que no haya nada que medir.
      if (hasNewCode && lineConditions.has(condition.metric)) {
        console.log(
          `  FALLA ${condition.metric}: sin medida pese a ${linesToCover} líneas nuevas por cubrir`,
        );
        failures += 1;
        continue;
      }
      console.log(`  N/A   ${condition.metric}: Sonar no reporta la medida`);
      notApplicable += 1;
      continue;
    }

    const passes =
      condition.op === 'LT'
        ? actual >= Number(condition.error)
        : actual <= Number(condition.error);
    console.log(
      `  ${passes ? 'OK   ' : 'FALLA'} ${condition.metric}: ${actual} ` +
        `(política ${condition.op} ${condition.error})`,
    );
    if (!passes) failures += 1;
  }

  if (failures > 0) {
    throw new Error(
      `${failures} condición(es) incumplidas en el PR #${pullRequest}.`,
    );
  }
  const suffix = notApplicable > 0 ? ` (${notApplicable} condición(es) N/A)` : '';
  console.log(`PR #${pullRequest}: política cumplida${suffix}.`);
}

function printPlan(): void {
  console.log(`Gate:         ${GATE_NAME} (copia de ${BASE_GATE_NAME})`);
  console.log(`Organización: ${ORGANIZATION}`);
  console.log(`Proyecto:     ${PROJECT_KEY}`);
  console.log('Condiciones sobre código nuevo:');
  for (const condition of SONAR_GATE_CONDITIONS) {
    const meaning = condition.op === 'LT' ? 'mínimo' : 'máximo';
    console.log(
      `  - ${condition.metric}: ${condition.op} ${condition.error} (${meaning} ${condition.error})`,
    );
  }
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const args = new Set(argv);
  if (args.has('--plan')) {
    printPlan();
    return;
  }

  const auditIndex = argv.indexOf('--audit-pr');
  if (auditIndex >= 0) {
    const pullRequest = argv[auditIndex + 1];
    if (!pullRequest) {
      throw new Error('Falta el número de PR para --audit-pr.');
    }
    await auditPullRequest(pullRequest);
    return;
  }

  if (args.has('--check')) {
    const result = await verify();
    console.log(
      `Gate verificada: «${result.gate}» asignada a ${PROJECT_KEY} con ${result.conditions} condiciones.`,
    );
    return;
  }

  const gate = await ensureGate();
  await syncConditions(gate);
  await assign(gate);
  const result = await verify();
  console.log(
    `Gate aplicada: «${result.gate}» asignada a ${PROJECT_KEY} con ${result.conditions} condiciones.`,
  );
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
