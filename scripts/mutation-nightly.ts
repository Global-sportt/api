#!/usr/bin/env ts-node
/**
 * Medición nightly de un solo archivo con `stryker.nightly.conf.json`.
 *
 * Genera una config hija con `mutate: [archivo]`, corre Stryker con
 * `--incremental` y publica el resumen (tiempo real, mutantes, score y minutos
 * por mutante) en `reports/mutation/nightly-summary.json` y en el step summary
 * de GitHub Actions.
 *
 * Uso:
 *   npx ts-node scripts/mutation-nightly.ts --file src/modules/.../x.service.ts
 *
 * Sale con el código de Stryker; si no hay informe, sale con 1 para que el job
 * de la matriz quede rojo en vez de silencioso.
 */
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { isAbsolute, join, normalize, relative } from 'node:path';

const BASE_CONFIG = 'stryker.nightly.conf.json';
const REPORT_DIR = join('reports', 'mutation');
const RAW_REPORT = join(REPORT_DIR, 'nightly.json');
const SUMMARY_REPORT = join(REPORT_DIR, 'nightly-summary.json');
const GENERATED_CONFIG = join(REPORT_DIR, 'nightly.stryker.json');

type MutantStatus =
  | 'Killed'
  | 'Survived'
  | 'NoCoverage'
  | 'Timeout'
  | 'RuntimeError'
  | 'CompileError'
  | 'Ignored';

interface StrykerMutant {
  status: MutantStatus;
}

interface StrykerReport {
  files: Record<string, { mutants: StrykerMutant[] }>;
}

interface Totals {
  mutants: number;
  killed: number;
  survived: number;
  noCoverage: number;
  timeout: number;
  runtimeError: number;
  compileError: number;
  ignored: number;
}

interface Summary {
  file: string;
  ranAt: string;
  status: 'ok' | 'failed' | 'no-report' | 'no-target';
  incremental: boolean;
  durationSeconds: number;
  minutesPerMutant: number | null;
  totals: Totals;
  totalScore: number | null;
  coveredScore: number | null;
  strykerExitCode: number | null;
}

function parseArgs(argv: string[]): { file: string; incremental: boolean } {
  let file = '';
  let incremental = true;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = argv[index + 1];
    if (arg === '--file') {
      if (!next) throw new Error('--file necesita una ruta');
      file = next;
      index += 1;
      continue;
    }
    if (arg === '--no-incremental') {
      incremental = false;
      continue;
    }
    throw new Error(`Argumento desconocido: ${arg}`);
  }

  if (!file) {
    throw new Error('Falta --file <ruta al archivo a mutar>');
  }
  return { file, incremental };
}

/**
 * Stryker resuelve `mutate` a rutas relativas al cwd. Normalizar antes de
 * generar la config y de buscar en el informe evita que `./src/x.ts` y
 * `src/x.ts` acaben en claves distintas (y en un resumen con 0 mutantes).
 */
function normalizeTarget(file: string): string {
  const raw = isAbsolute(file) ? relative(process.cwd(), file) : normalize(file);
  const normalized = raw.split('\\').join('/').replace(/^\.\//, '');

  if (!normalized || normalized.startsWith('..')) {
    throw new Error(`--file debe estar dentro del repositorio: ${file}`);
  }
  return normalized;
}

function emptyTotals(): Totals {
  return {
    mutants: 0,
    killed: 0,
    survived: 0,
    noCoverage: 0,
    timeout: 0,
    runtimeError: 0,
    compileError: 0,
    ignored: 0,
  };
}

function countMutant(totals: Totals, status: MutantStatus): void {
  if (status === 'Ignored') {
    totals.ignored += 1;
    return;
  }

  totals.mutants += 1;
  switch (status) {
    case 'Killed':
      totals.killed += 1;
      break;
    case 'Survived':
      totals.survived += 1;
      break;
    case 'NoCoverage':
      totals.noCoverage += 1;
      break;
    case 'Timeout':
      totals.timeout += 1;
      break;
    case 'RuntimeError':
      totals.runtimeError += 1;
      break;
    case 'CompileError':
      totals.compileError += 1;
      break;
    default:
      break;
  }
}

/**
 * Stryker cuenta un timeout como detectado y excluye de los denominadores los
 * mutantes inválidos (`RuntimeError`/`CompileError`).
 */
function totalScore(totals: Totals): number | null {
  const denominator =
    totals.killed + totals.survived + totals.timeout + totals.noCoverage;
  if (denominator === 0) return null;
  return ((totals.killed + totals.timeout) / denominator) * 100;
}

/** Excluye `NoCoverage`: mide qué se mata donde un test llega a ejecutarse. */
function coveredScore(totals: Totals): number | null {
  const denominator = totals.killed + totals.survived + totals.timeout;
  if (denominator === 0) return null;
  return ((totals.killed + totals.timeout) / denominator) * 100;
}

function formatScore(score: number | null): string {
  return score === null ? '—' : `${score.toFixed(1)} %`;
}

function formatDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return minutes > 0 ? `${minutes} min ${rest} s` : `${rest} s`;
}

function writeGeneratedConfig(file: string, incremental: boolean): void {
  const base = JSON.parse(readFileSync(BASE_CONFIG, 'utf8')) as Record<
    string,
    unknown
  >;

  const config: Record<string, unknown> = {
    ...base,
    mutate: [file],
    jsonReporter: { fileName: RAW_REPORT },
  };
  if (incremental) {
    config.incrementalFile = join(REPORT_DIR, 'nightly.incremental.json');
  } else {
    delete config.incrementalFile;
  }

  writeFileSync(GENERATED_CONFIG, `${JSON.stringify(config, null, 2)}\n`);
}

function findMutants(
  report: StrykerReport,
  file: string,
): StrykerMutant[] | null {
  const normalized = file.replace(/\\/g, '/');
  const key = Object.keys(report.files).find(
    (candidate) => candidate.replace(/\\/g, '/') === normalized,
  );
  if (key) return report.files[key].mutants;

  const suffix = `/${normalized}`;
  const fallback = Object.keys(report.files).find((candidate) =>
    candidate.replace(/\\/g, '/').endsWith(suffix),
  );
  return fallback ? report.files[fallback].mutants : null;
}

function renderSummary(summary: Summary): string {
  const lines: string[] = [];
  lines.push(`## Mutación nightly — \`${summary.file}\``);
  lines.push('');
  lines.push(
    `> Modo: ${summary.incremental ? 'caché incremental' : 'sin caché (`--no-incremental`)'}.`,
  );
  lines.push('');

  if (summary.status === 'no-report') {
    lines.push(
      `> Stryker no produjo informe (código de salida: ${summary.strykerExitCode ?? '—'}). El job queda rojo para que la falta de señal no pase inadvertida.`,
    );
    lines.push('');
    return `${lines.join('\n')}\n`;
  }

  if (summary.status === 'no-target') {
    lines.push(
      '> El informe no contiene este archivo. Stryker pudo no instrumentarlo (0 mutantes) o el patrón de `mutate` no coincide; no se publica un score.',
    );
    lines.push('');
    return `${lines.join('\n')}\n`;
  }

  if (summary.status === 'failed') {
    lines.push(
      `> Stryker terminó con código ${summary.strykerExitCode ?? '—'}: el informe puede estar incompleto.`,
    );
    lines.push('');
  }

  const { totals } = summary;
  lines.push('| Métrica | Valor |');
  lines.push('|---|---:|');
  lines.push(`| Tiempo | ${formatDuration(summary.durationSeconds)} |`);
  lines.push(`| Mutantes | ${totals.mutants} |`);
  lines.push(`| Eliminados | ${totals.killed} |`);
  lines.push(`| Supervivientes | ${totals.survived} |`);
  lines.push(`| Sin cobertura | ${totals.noCoverage} |`);
  lines.push(`| Timeout | ${totals.timeout} |`);
  lines.push(`| Errores | ${totals.runtimeError + totals.compileError} |`);
  lines.push(`| Ignorados | ${totals.ignored} |`);
  lines.push(`| Score total | ${formatScore(summary.totalScore)} |`);
  lines.push(`| Score cubierto | ${formatScore(summary.coveredScore)} |`);
  lines.push(
    `| Minutos por mutante | ${summary.minutesPerMutant === null ? '—' : summary.minutesPerMutant.toFixed(3)} |`,
  );
  lines.push('');
  lines.push(
    'Total = (eliminados + timeout) / (eliminados + supervivientes + timeout + sin cobertura). Cubierto excluye los mutantes sin cobertura. Los errores de ejecución/compilación quedan fuera de ambos denominadores.',
  );
  lines.push('');
  return `${lines.join('\n')}\n`;
}

function main(): void {
  const { file, incremental } = parseArgs(process.argv.slice(2));
  const target = normalizeTarget(file);
  if (!existsSync(target)) {
    throw new Error(`No existe el archivo: ${target}`);
  }

  mkdirSync(REPORT_DIR, { recursive: true });
  rmSync(RAW_REPORT, { force: true });
  writeGeneratedConfig(target, incremental);

  const startedAt = Date.now();
  const stryker = spawnSync(
    'npx',
    [
      'stryker',
      'run',
      GENERATED_CONFIG,
      ...(incremental ? ['--incremental'] : []),
    ],
    { stdio: 'inherit' },
  );
  const durationSeconds = Math.max(
    1,
    Math.round((Date.now() - startedAt) / 1000),
  );

  const ranAt = new Date().toISOString();
  const totals = emptyTotals();

  if (!existsSync(RAW_REPORT)) {
    writeSummary({
      file: target,
      ranAt,
      status: 'no-report',
      incremental,
      durationSeconds,
      minutesPerMutant: null,
      totals,
      totalScore: null,
      coveredScore: null,
      strykerExitCode: stryker.status,
    });
    process.exitCode = 1;
    return;
  }

  const report = JSON.parse(readFileSync(RAW_REPORT, 'utf8')) as StrykerReport;
  const mutants = findMutants(report, target);

  if (mutants === null) {
    writeSummary({
      file: target,
      ranAt,
      status: 'no-target',
      incremental,
      durationSeconds,
      minutesPerMutant: null,
      totals,
      totalScore: null,
      coveredScore: null,
      strykerExitCode: stryker.status,
    });
    process.exitCode = 1;
    return;
  }

  for (const mutant of mutants) {
    countMutant(totals, mutant.status);
  }

  const failed = stryker.status !== 0;
  writeSummary({
    file: target,
    ranAt,
    status: failed ? 'failed' : 'ok',
    incremental,
    durationSeconds,
    minutesPerMutant:
      totals.mutants > 0 ? durationSeconds / 60 / totals.mutants : null,
    totals,
    totalScore: totalScore(totals),
    coveredScore: coveredScore(totals),
    strykerExitCode: stryker.status,
  });

  if (failed) {
    process.exitCode = stryker.status ?? 1;
  }
}

function writeSummary(summary: Summary): void {
  writeFileSync(SUMMARY_REPORT, `${JSON.stringify(summary, null, 2)}\n`);
  appendSummary(renderSummary(summary));
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
}

function appendSummary(markdown: string): void {
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
  }
}

main();
