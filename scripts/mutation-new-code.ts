#!/usr/bin/env ts-node
/**
 * Cobertura de mutantes sobre las líneas que añade un PR — modo reporte.
 *
 * Mide solo el código nuevo: corre Stryker contra los archivos de `src/` que
 * cambiaron y cuenta los mutantes cuya línea cae dentro de un rango añadido
 * por el diff. Así el histórico no bloquea nada y lo nuevo se puede exigir
 * desde el primer día.
 *
 * Uso:
 *   npx ts-node scripts/mutation-new-code.ts --base origin/develop
 *   npx ts-node scripts/mutation-new-code.ts --files src/modules/x/x.ts
 *   npx ts-node scripts/mutation-new-code.ts --base origin/develop --enforce
 *
 * Por defecto NO falla (`--enforce` lo activa y exige `--threshold`, 60 por
 * defecto sobre los mutantes cubiertos). El informe queda en
 * `reports/mutation/new-code.json` y, en CI, en el step summary.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DEFAULT_BASE = 'origin/develop';
const DEFAULT_THRESHOLD = 60;
const DEFAULT_MAX_FILES = 10;
const REPORT_DIR = join('reports', 'mutation');
const RAW_REPORT = join(REPORT_DIR, 'new-code.raw.json');
const SUMMARY_REPORT = join(REPORT_DIR, 'new-code.json');
const STRYKER_CONFIG = join(REPORT_DIR, 'new-code.stryker.json');
const INCREMENTAL_FILE = join(REPORT_DIR, 'new-code.incremental.json');

interface Options {
  base: string;
  files: string[];
  threshold: number;
  maxFiles: number;
  enforce: boolean;
}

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
  location: { start: { line: number } };
}

interface StrykerReport {
  files: Record<string, { mutants: StrykerMutant[] }>;
}

interface Totals {
  mutants: number;
  killed: number;
  survived: number;
  timeout: number;
  noCoverage: number;
  other: number;
}

interface FileResult {
  file: string;
  addedLines: number;
  ignored: number;
  totals: Totals;
  coveredScore: number | null;
  totalScore: number | null;
}

function parseArgs(argv: string[]): Options {
  const options: Options = {
    base: process.env.MUTATION_BASE ?? DEFAULT_BASE,
    files: [],
    threshold: Number(process.env.MUTATION_THRESHOLD ?? DEFAULT_THRESHOLD),
    maxFiles: Number(process.env.MUTATION_MAX_FILES ?? DEFAULT_MAX_FILES),
    enforce: process.env.MUTATION_GATE_ENFORCE === 'true',
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = argv[index + 1];
    switch (arg) {
      case '--base':
        if (!next) throw new Error('--base necesita un valor');
        options.base = next;
        index += 1;
        break;
      case '--files':
        if (!next) throw new Error('--files necesita una lista separada por comas');
        options.files = next
          .split(',')
          .map((file) => file.trim())
          .filter(Boolean);
        index += 1;
        break;
      case '--threshold':
        options.threshold = Number(next);
        index += 1;
        break;
      case '--max-files':
        options.maxFiles = Number(next);
        index += 1;
        break;
      case '--enforce':
        options.enforce = true;
        break;
      default:
        throw new Error(`Argumento desconocido: ${arg}`);
    }
  }

  if (!Number.isFinite(options.threshold)) {
    throw new Error('--threshold debe ser un número');
  }
  return options;
}

function git(args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

/** Archivos de producción tocados por el PR, sin specs ni declaraciones. */
function changedProductionFiles(baseRef: string): string[] {
  const mergeBase = git(['merge-base', baseRef, 'HEAD']);
  const output = git([
    'diff',
    '--name-only',
    mergeBase,
    'HEAD',
    '--',
    'src',
  ]);
  return output
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.endsWith('.ts'))
    .filter((line) => !line.endsWith('.spec.ts') && !line.endsWith('.d.ts'));
}

const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;

/**
 * Rangos de líneas añadidas (`+c,d`) por archivo. `-U0` evita contexto, así
 * que un `+3,2` significa exactamente las líneas 3 y 4 del archivo nuevo.
 */
function addedRanges(baseRef: string, file: string): Array<[number, number]> {
  const mergeBase = git(['merge-base', baseRef, 'HEAD']);
  const diff = execFileSync(
    'git',
    ['diff', '-U0', mergeBase, 'HEAD', '--', file],
    { encoding: 'utf8' },
  );
  const ranges: Array<[number, number]> = [];

  for (const line of diff.split('\n')) {
    const match = HUNK.exec(line);
    if (!match) continue;
    const start = Number(match[1]);
    const count = match[2] === undefined ? 1 : Number(match[2]);
    if (count > 0) ranges.push([start, start + count - 1]);
  }

  return ranges;
}

function inRanges(line: number, ranges: Array<[number, number]>): boolean {
  return ranges.some(([start, end]) => line >= start && line <= end);
}

function emptyTotals(): Totals {
  return {
    mutants: 0,
    killed: 0,
    survived: 0,
    timeout: 0,
    noCoverage: 0,
    other: 0,
  };
}

function countMutant(totals: Totals, status: MutantStatus): void {
  totals.mutants += 1;
  switch (status) {
    case 'Killed':
      totals.killed += 1;
      break;
    case 'Survived':
      totals.survived += 1;
      break;
    case 'Timeout':
      totals.timeout += 1;
      break;
    case 'NoCoverage':
      totals.noCoverage += 1;
      break;
    case 'Ignored':
      totals.mutants -= 1;
      break;
    default:
      totals.other += 1;
  }
}

function coveredScore(totals: Totals): number | null {
  const denominator = totals.killed + totals.survived + totals.timeout;
  if (denominator === 0) return null;
  return (totals.killed / denominator) * 100;
}

function totalScore(totals: Totals): number | null {
  if (totals.mutants === 0) return null;
  return (totals.killed / totals.mutants) * 100;
}

function formatScore(score: number | null): string {
  return score === null ? '—' : `${score.toFixed(1)} %`;
}

function writeStrykerConfig(files: string[]): void {
  const config = {
    $schema: './node_modules/@stryker-mutator/core/schema/stryker-schema.json',
    packageManager: 'npm',
    testRunner: 'jest',
    jest: {
      projectType: 'custom',
      configFile: 'package.json',
      enableFindRelatedTests: true,
      config: { maxWorkers: 1 },
    },
    coverageAnalysis: 'perTest',
    // Los mutantes estáticos (constantes, regex y decoradores de módulo) no se
    // pueden atribuir a un test: cada uno re-ejecuta la suite entera y en un PR
    // grande son ~90 % del tiempo. Se ignoran en el gate de código nuevo; la
    // línea base del módulo (docs/quality-gate.md) sí los mide.
    ignoreStatic: true,
    mutate: files,
    reporters: ['clear-text', 'json'],
    jsonReporter: { fileName: RAW_REPORT },
    incrementalFile: INCREMENTAL_FILE,
    concurrency: 1,
    timeoutMS: 20000,
    thresholds: { high: 80, low: 60, break: null },
  };

  writeFileSync(STRYKER_CONFIG, `${JSON.stringify(config, null, 2)}\n`);
}

function runStryker(): void {
  execFileSync('npx', ['stryker', 'run', STRYKER_CONFIG, '--incremental'], {
    stdio: 'inherit',
  });
}

function collectResults(
  report: StrykerReport,
  files: string[],
  baseRef: string,
): FileResult[] {
  const results: FileResult[] = [];

  for (const file of files) {
    const ranges = addedRanges(baseRef, file);
    const totals = emptyTotals();
    const mutants = report.files[file]?.mutants ?? [];
    let ignored = 0;

    for (const mutant of mutants) {
      if (!inRanges(mutant.location.start.line, ranges)) continue;
      if (mutant.status === 'Ignored') {
        ignored += 1;
        continue;
      }
      countMutant(totals, mutant.status);
    }

    results.push({
      file,
      addedLines: ranges.reduce(
        (sum, [start, end]) => sum + (end - start + 1),
        0,
      ),
      ignored,
      totals,
      coveredScore: coveredScore(totals),
      totalScore: totalScore(totals),
    });
  }

  return results;
}

function renderSummary(
  results: FileResult[],
  options: Options,
  skipped: string[],
): string {
  const lines: string[] = [];
  lines.push('## Mutantes en líneas nuevas (reporte)');
  lines.push('');
  lines.push(
    `Base: \`${options.base}\` · umbral de referencia: ${options.threshold} % cubierto · modo: ${
      options.enforce ? 'bloqueante' : 'reporte'
    }`,
  );
  lines.push('');

  if (skipped.length > 0) {
    lines.push(
      `> Se omitieron ${skipped.length} archivo(s) por el tope de ${options.maxFiles}: ${skipped.join(', ')}`,
    );
    lines.push('');
  }

  const ignoredTotal = results.reduce((sum, result) => sum + result.ignored, 0);
  if (ignoredTotal > 0) {
    lines.push(
      `> ${ignoredTotal} mutante(s) estático(s) ignorado(s) (\`ignoreStatic\`): no se ejecutan por PR; su línea base está en \`docs/quality-gate.md\`.`,
    );
    lines.push('');
  }

  lines.push(
    '| Archivo | Líneas nuevas | Mutantes | Eliminados | Supervivientes | Sin cubrir | Cubierto | Total |',
  );
  lines.push('|---|---:|---:|---:|---:|---:|---:|---:|');

  for (const result of results) {
    lines.push(
      `| \`${result.file}\` | ${result.addedLines} | ${result.totals.mutants} | ${result.totals.killed} | ${result.totals.survived} | ${result.totals.noCoverage} | ${formatScore(result.coveredScore)} | ${formatScore(result.totalScore)} |`,
    );
  }

  const total = results.reduce<Totals>((acc, result) => {
    acc.mutants += result.totals.mutants;
    acc.killed += result.totals.killed;
    acc.survived += result.totals.survived;
    acc.timeout += result.totals.timeout;
    acc.noCoverage += result.totals.noCoverage;
    acc.other += result.totals.other;
    return acc;
  }, emptyTotals());

  lines.push(
    `| **Total** | ${results.reduce((sum, result) => sum + result.addedLines, 0)} | ${total.mutants} | ${total.killed} | ${total.survived} | ${total.noCoverage} | ${formatScore(coveredScore(total))} | ${formatScore(totalScore(total))} |`,
  );
  lines.push('');
  lines.push(
    'Cubierto = eliminados / (eliminados + supervivientes + timeout). Total = eliminados / todos los mutantes de las líneas nuevas.',
  );

  return `${lines.join('\n')}\n`;
}

function main(): void {
  const options = parseArgs(process.argv.slice(2));

  mkdirSync(REPORT_DIR, { recursive: true });

  const changed =
    options.files.length > 0
      ? options.files.filter((file) => existsSync(file))
      : changedProductionFiles(options.base);
  const skipped = changed.slice(options.maxFiles);
  const files = changed.slice(0, options.maxFiles);

  if (files.length === 0) {
    const summary = [
      '## Mutantes en líneas nuevas (reporte)',
      '',
      'Sin archivos de producción cambiados: no hay nada que medir.',
      '',
    ].join('\n');
    writeFileSync(SUMMARY_REPORT, `${JSON.stringify({ files: [], skipped }, null, 2)}\n`);
    process.stdout.write(summary);
    appendStepSummary(summary);
    return;
  }

  writeStrykerConfig(files);

  let failure: string | null = null;
  try {
    runStryker();
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  }

  if (!existsSync(RAW_REPORT)) {
    const summary = renderSummary(
      files.map((file) => ({
        file,
        addedLines: addedRanges(options.base, file).reduce(
          (sum, [start, end]) => sum + (end - start + 1),
          0,
        ),
        ignored: 0,
        totals: emptyTotals(),
        coveredScore: null,
        totalScore: null,
      })),
      options,
      skipped,
    ).concat(`\n> Stryker no produjo informe: ${failure ?? 'sin detalle'}\n`);
    writeFileSync(SUMMARY_REPORT, `${JSON.stringify({ files: [], skipped, failure }, null, 2)}\n`);
    process.stdout.write(summary);
    appendStepSummary(summary);
    // En modo reporte un fallo de la herramienta no tumba el PR.
    if (options.enforce && failure) process.exitCode = 1;
    return;
  }

  const report = JSON.parse(readFileSync(RAW_REPORT, 'utf8')) as StrykerReport;
  const results = collectResults(report, files, options.base);
  const summary = renderSummary(results, options, skipped);

  writeFileSync(
    SUMMARY_REPORT,
    `${JSON.stringify({ base: options.base, threshold: options.threshold, enforce: options.enforce, files: results, skipped }, null, 2)}\n`,
  );
  process.stdout.write(summary);
  appendStepSummary(summary);

  const total = results.reduce<Totals>((acc, result) => {
    acc.mutants += result.totals.mutants;
    acc.killed += result.totals.killed;
    acc.survived += result.totals.survived;
    acc.timeout += result.totals.timeout;
    acc.noCoverage += result.totals.noCoverage;
    return acc;
  }, emptyTotals());
  const score = coveredScore(total);

  if (options.enforce && score !== null && score < options.threshold) {
    process.stderr.write(
      `\nGate de mutantes: ${score.toFixed(1)} % < ${options.threshold} % en las líneas nuevas.\n`,
    );
    process.exitCode = 1;
  }
}

function appendStepSummary(summary: string): void {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (!file) return;
  try {
    writeFileSync(file, summary, { flag: 'a' });
  } catch {
    // El resumen es informativo: si no se puede escribir, el job sigue.
  }
}

try {
  main();
} catch (error) {
  process.stderr.write(
    `mutation-new-code: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
}
