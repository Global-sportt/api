#!/usr/bin/env ts-node
/**
 * Presupuesto de arquitectura de la API.
 *
 * Impide que el tamaño de las clases y de sus métodos siga creciendo. El
 * baseline guarda únicamente las claves que hoy superan algún límite; una
 * clave nueva debe nacer por debajo del límite y una clave existente solo
 * puede bajar.
 *
 * Uso:
 *   npx ts-node scripts/ci/check-architecture.ts --check
 *   npx ts-node scripts/ci/check-architecture.ts --update
 *   npx ts-node scripts/ci/check-architecture.ts --init
 *   npx ts-node scripts/ci/check-architecture.ts --move 'Clase.metodo -> OtraClase.metodo'
 *
 * Definiciones (ver docs/adr/ADR-007-presupuesto-de-tamano.md):
 *  - Líneas de clase: desde la primera línea de la declaración (decoradores
 *    incluidos) hasta su llave de cierre.
 *  - Líneas de método: mismo criterio para el método, constructor o accessor.
 *  - Ramas: cada `if` (un `else if` es un `if` anidado y suma otra), cada
 *    `case` (no `default`), cada ternario, cada `&&`, `||` y `??`, y cada
 *    `catch`. No cuentan `for`, `while`, `?.` ni asignaciones (`&&=`, etc.).
 *  - Métodos por clase: métodos, constructores, getters y setters declarados
 *    directamente en la clase.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as ts from 'typescript';

const LIMITS = {
  classLines: 400,
  methodLines: 80,
  branches: 40,
  methods: 15,
} as const;

type LimitKey = keyof typeof LIMITS;
type ClassMetric = 'lines' | 'branches' | 'methods';

const CLASS_METRICS: readonly ClassMetric[] = ['lines', 'branches', 'methods'];

const LIMIT_OF_CLASS_METRIC: Record<ClassMetric, LimitKey> = {
  lines: 'classLines',
  branches: 'branches',
  methods: 'methods',
};

const METRIC_LABEL: Record<LimitKey, string> = {
  classLines: 'líneas de clase',
  methodLines: 'líneas de método',
  branches: 'ramas',
  methods: 'métodos',
};

const BASELINE_VERSION = 1;
const BASELINE_GENERATED_BY =
  'npx ts-node scripts/ci/check-architecture.ts --init';

interface ClassBaseline {
  lines: number;
  branches: number;
  methods: number;
}

interface MethodBaseline {
  lines: number;
}

interface ExceptionEntry {
  key: string;
  metric: LimitKey;
  limit: number;
  reason: string;
  expires: string;
  approvedBy: string;
}

interface Baseline {
  version: number;
  generatedBy: string;
  limits: typeof LIMITS;
  classes: Record<string, ClassBaseline>;
  methods: Record<string, MethodBaseline>;
  exceptions: ExceptionEntry[];
}

export interface ScannedMethod {
  key: string;
  lines: number;
}

export interface ScannedClass {
  key: string;
  lines: number;
  branches: number;
  methods: Map<string, ScannedMethod>;
}

export interface ScanResult {
  classes: Map<string, ScannedClass>;
  methods: Map<string, ScannedMethod>;
}

class ArchitectureError extends Error {}

function fail(message: string): never {
  throw new ArchitectureError(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

function toPosix(value: string): string {
  return value.split(path.sep).join('/');
}

function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortedRecord<T>(entries: Iterable<[string, T]>): Record<string, T> {
  const result: Record<string, T> = {};
  for (const [key, value] of [...entries].sort(([a], [b]) =>
    compareKeys(a, b),
  )) {
    result[key] = value;
  }
  return result;
}

function listTypeScriptFiles(directory: string): string[] {
  if (!fs.existsSync(directory)) {
    fail(`No existe el directorio de fuentes: ${directory}`);
  }
  const files: string[] = [];
  const visit = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const absolute = path.join(current, entry.name);
      if (entry.isDirectory()) {
        visit(absolute);
      } else if (entry.isFile() && entry.name.endsWith('.ts')) {
        files.push(absolute);
      }
    }
  };
  visit(directory);
  return files.sort(compareKeys);
}

function lineOf(node: ts.Node, sourceFile: ts.SourceFile, end = false): number {
  const position = end ? node.getEnd() : node.getStart(sourceFile);
  return sourceFile.getLineAndCharacterOfPosition(position).line;
}

function spanLines(node: ts.Node, sourceFile: ts.SourceFile): number {
  return lineOf(node, sourceFile, true) - lineOf(node, sourceFile) + 1;
}

function methodName(
  node:
    | ts.MethodDeclaration
    | ts.ConstructorDeclaration
    | ts.GetAccessorDeclaration
    | ts.SetAccessorDeclaration,
  sourceFile: ts.SourceFile,
): string {
  if (ts.isConstructorDeclaration(node)) {
    return 'constructor';
  }
  if (ts.isGetAccessorDeclaration(node)) {
    return `get ${node.name.getText(sourceFile)}`;
  }
  if (ts.isSetAccessorDeclaration(node)) {
    return `set ${node.name.getText(sourceFile)}`;
  }
  return node.name.getText(sourceFile);
}

function countBranches(
  node: ts.Node,
  root: ts.ClassDeclaration | ts.ClassExpression,
): number {
  if (
    node !== root &&
    (ts.isClassDeclaration(node) || ts.isClassExpression(node))
  ) {
    return 0;
  }

  let branches = 0;
  if (ts.isIfStatement(node)) {
    branches += 1;
  } else if (ts.isCaseClause(node)) {
    branches += 1;
  } else if (ts.isConditionalExpression(node)) {
    branches += 1;
  } else if (ts.isCatchClause(node)) {
    branches += 1;
  } else if (ts.isBinaryExpression(node)) {
    const operator = node.operatorToken.kind;
    if (
      operator === ts.SyntaxKind.AmpersandAmpersandToken ||
      operator === ts.SyntaxKind.BarBarToken ||
      operator === ts.SyntaxKind.QuestionQuestionToken
    ) {
      branches += 1;
    }
  }

  node.forEachChild((child) => {
    branches += countBranches(child, root);
  });
  return branches;
}

function isStaticMember(member: ts.ClassElement): boolean {
  const modifiers = ts.canHaveModifiers(member) ? ts.getModifiers(member) : undefined;
  return (
    modifiers?.some(
      (modifier: ts.ModifierLike) =>
        modifier.kind === ts.SyntaxKind.StaticKeyword,
    ) ?? false
  );
}

function lexicalScope(
  node: ts.ClassDeclaration | ts.ClassExpression,
  sourceFile: ts.SourceFile,
  blockOrdinals: Map<ts.Block, number>,
): string[] {
  const parts: string[] = [];
  let current: ts.Node | undefined = node.parent;

  while (current && !ts.isSourceFile(current)) {
    if (ts.isClassDeclaration(current) || ts.isClassExpression(current)) {
      parts.unshift(
        current.name?.text ?? `anonymous@${lineOf(current, sourceFile) + 1}`,
      );
    } else if (ts.isBlock(current) && blockOrdinals.has(current)) {
      parts.unshift(`block${blockOrdinals.get(current)}`);
    } else if (ts.isFunctionDeclaration(current)) {
      parts.unshift(
        current.name?.text ?? `function@${lineOf(current, sourceFile) + 1}`,
      );
    } else if (
      ts.isVariableDeclaration(current) &&
      current.initializer &&
      ts.isClassExpression(current.initializer) &&
      !current.initializer.name
    ) {
      parts.unshift(current.name.getText(sourceFile));
    } else if (
      ts.isPropertyAssignment(current) &&
      current.initializer &&
      ts.isClassExpression(current.initializer) &&
      !current.initializer.name
    ) {
      parts.unshift(current.name.getText(sourceFile));
    } else if (
      ts.isPropertyAssignment(current) &&
      current.initializer &&
      ts.isObjectLiteralExpression(current.initializer)
    ) {
      parts.unshift(current.name.getText(sourceFile));
    } else if (
      ts.isVariableDeclaration(current) &&
      current.initializer &&
      ts.isObjectLiteralExpression(current.initializer)
    ) {
      parts.unshift(current.name.getText(sourceFile));
    } else if (
      ts.isVariableDeclaration(current) &&
      current.initializer &&
      (ts.isArrowFunction(current.initializer) ||
        ts.isFunctionExpression(current.initializer))
    ) {
      parts.unshift(current.name.getText(sourceFile));
    } else if (
      ts.isPropertyAssignment(current) &&
      current.initializer &&
      (ts.isArrowFunction(current.initializer) ||
        ts.isFunctionExpression(current.initializer))
    ) {
      parts.unshift(current.name.getText(sourceFile));
    } else if (
      ts.isMethodDeclaration(current) ||
      ts.isConstructorDeclaration(current) ||
      ts.isGetAccessorDeclaration(current) ||
      ts.isSetAccessorDeclaration(current)
    ) {
      parts.unshift(methodName(current, sourceFile));
    }
    current = current.parent;
  }

  return parts;
}

function isFunctionBodyBlock(block: ts.Block): boolean {
  const parent = block.parent;
  return (
    ts.isFunctionDeclaration(parent) ||
    ts.isFunctionExpression(parent) ||
    ts.isArrowFunction(parent) ||
    ts.isMethodDeclaration(parent) ||
    ts.isConstructorDeclaration(parent) ||
    ts.isGetAccessorDeclaration(parent) ||
    ts.isSetAccessorDeclaration(parent) ||
    parent.kind === ts.SyntaxKind.ClassStaticBlockDeclaration
  );
}

function isLexicalOwner(node: ts.Node): boolean {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node) ||
    node.kind === ts.SyntaxKind.ClassStaticBlockDeclaration
  );
}

function lexicalOwner(node: ts.Node): ts.Node {
  let current: ts.Node | undefined = node.parent;
  while (current && !ts.isSourceFile(current)) {
    if (isLexicalOwner(current)) {
      return current;
    }
    current = current.parent;
  }
  return current ?? node.getSourceFile();
}

function blockOrdinalsFor(sourceFile: ts.SourceFile): Map<ts.Block, number> {
  const ordinals = new Map<ts.Block, number>();
  const counters = new Map<ts.Node, number>();
  const visit = (node: ts.Node): void => {
    if (ts.isBlock(node) && !isFunctionBodyBlock(node)) {
      const owner = lexicalOwner(node);
      const ordinal = (counters.get(owner) ?? 0) + 1;
      counters.set(owner, ordinal);
      ordinals.set(node, ordinal);
    }
    node.forEachChild(visit);
  };
  visit(sourceFile);
  return ordinals;
}

export function scanSources(root: string): ScanResult {
  const sourceRoot = path.join(root, 'src');
  const classes = new Map<string, ScannedClass>();
  const methods = new Map<string, ScannedMethod>();

  for (const absoluteFile of listTypeScriptFiles(sourceRoot)) {
    const relativeFile = toPosix(path.relative(root, absoluteFile));
    if (relativeFile.endsWith('.spec.ts') || relativeFile.endsWith('.d.ts')) {
      continue;
    }

    const sourceText = fs.readFileSync(absoluteFile, 'utf8');
    const sourceFile = ts.createSourceFile(
      absoluteFile,
      sourceText,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );
    const blockOrdinals = blockOrdinalsFor(sourceFile);

    const visit = (node: ts.Node): void => {
      if (!ts.isClassDeclaration(node) && !ts.isClassExpression(node)) {
        node.forEachChild(visit);
        return;
      }

      const anonymousLine = lineOf(node, sourceFile) + 1;
      const parent = node.parent;
      const namedByParent =
        !node.name &&
        ((ts.isVariableDeclaration(parent) && parent.initializer === node) ||
          (ts.isPropertyAssignment(parent) && parent.initializer === node));
      const className =
        node.name?.text ?? (namedByParent ? '' : `anonymous@${anonymousLine}`);
      const scope = lexicalScope(node, sourceFile, blockOrdinals);
      const key = `${relativeFile}#${[...scope, className]
        .filter((part) => part !== '')
        .join('.')}`;
      if (classes.has(key)) {
        fail(`Clase duplicada en el mismo ámbito: ${key}`);
      }

      const classMethods = new Map<string, ScannedMethod>();
      for (const member of node.members) {
        if (
          !ts.isMethodDeclaration(member) &&
          !ts.isConstructorDeclaration(member) &&
          !ts.isGetAccessorDeclaration(member) &&
          !ts.isSetAccessorDeclaration(member)
        ) {
          continue;
        }
        const name = methodName(member, sourceFile);
        // Estático y de instancia pueden compartir nombre: son miembros
        // distintos y deben conservar techos separados.
        const memberName = isStaticMember(member) ? `static:${name}` : name;
        const methodKey = `${key}.${memberName}`;
        const lines = spanLines(member, sourceFile);
        const previous = classMethods.get(memberName);
        // Las sobrecargas del mismo miembro comparten clave: se conserva la
        // firma más grande.
        if (!previous || lines > previous.lines) {
          classMethods.set(memberName, { key: methodKey, lines });
        }
      }

      const scanned: ScannedClass = {
        key,
        lines: spanLines(node, sourceFile),
        branches: countBranches(node, node),
        methods: classMethods,
      };
      classes.set(key, scanned);
      for (const method of classMethods.values()) {
        const existing = methods.get(method.key);
        if (!existing || method.lines > existing.lines) {
          methods.set(method.key, method);
        }
      }

      // Las clases anidadas se procesan como claves propias.
      node.forEachChild(visit);
    };

    visit(sourceFile);
  }

  return { classes, methods };
}

function parseBaseline(raw: unknown, file: string): Baseline {
  if (!isRecord(raw)) {
    fail(`El baseline ${file} debe ser un objeto JSON.`);
  }
  if (raw.version !== BASELINE_VERSION) {
    fail(
      `El baseline ${file} tiene version=${String(raw.version)}; se esperaba ${BASELINE_VERSION}.`,
    );
  }
  if (!isRecord(raw.limits)) {
    fail(`El baseline ${file} no declara limits.`);
  }
  for (const metric of Object.keys(LIMITS) as LimitKey[]) {
    if (raw.limits[metric] !== LIMITS[metric]) {
      fail(
        `El baseline ${file} intenta cambiar el límite ${metric}: ${String(
          raw.limits[metric],
        )} (esperado ${LIMITS[metric]}). Los límites viven en el script.`,
      );
    }
  }
  if (!isRecord(raw.classes)) {
    fail(`El baseline ${file} no declara classes.`);
  }
  if (!isRecord(raw.methods)) {
    fail(`El baseline ${file} no declara methods.`);
  }
  if (!Array.isArray(raw.exceptions)) {
    fail(`El baseline ${file} no declara exceptions.`);
  }

  const classes: Record<string, ClassBaseline> = {};
  for (const [key, value] of Object.entries(raw.classes)) {
    if (!key.startsWith('src/') || !key.includes('#')) {
      fail(`Clave de clase inválida en el baseline: ${key}`);
    }
    if (!isRecord(value)) {
      fail(`La entrada de clase ${key} debe ser un objeto.`);
    }
    const extra = Object.keys(value).filter(
      (field) => !CLASS_METRICS.includes(field as ClassMetric),
    );
    if (extra.length > 0) {
      fail(
        `La entrada de clase ${key} tiene campos desconocidos: ${extra.join(', ')}`,
      );
    }
    if (
      !isPositiveInteger(value.lines) ||
      !isNonNegativeInteger(value.branches) ||
      !isNonNegativeInteger(value.methods)
    ) {
      fail(
        `La entrada de clase ${key} debe tener lines>=1, branches>=0 y methods>=0.`,
      );
    }
    classes[key] = {
      lines: value.lines,
      branches: value.branches,
      methods: value.methods,
    };
  }

  const methods: Record<string, MethodBaseline> = {};
  for (const [key, value] of Object.entries(raw.methods)) {
    const hash = key.indexOf('#');
    if (hash < 0 || !key.slice(hash + 1).includes('.')) {
      fail(`Clave de método inválida en el baseline: ${key}`);
    }
    if (!key.startsWith('src/')) {
      fail(`Clave de método inválida en el baseline: ${key}`);
    }
    if (!isRecord(value)) {
      fail(`La entrada de método ${key} debe ser un objeto.`);
    }
    const extra = Object.keys(value).filter((field) => field !== 'lines');
    if (extra.length > 0) {
      fail(
        `La entrada de método ${key} tiene campos desconocidos: ${extra.join(', ')}`,
      );
    }
    if (!isPositiveInteger(value.lines)) {
      fail(`La entrada de método ${key} debe tener lines>=1.`);
    }
    methods[key] = { lines: value.lines };
  }

  const exceptions: ExceptionEntry[] = [];
  for (const [index, value] of raw.exceptions.entries()) {
    exceptions.push(parseException(value, `${file} exceptions[${index}]`));
  }

  return {
    version: BASELINE_VERSION,
    generatedBy:
      typeof raw.generatedBy === 'string'
        ? raw.generatedBy
        : BASELINE_GENERATED_BY,
    limits: { ...LIMITS },
    classes,
    methods,
    exceptions,
  };
}

function parseException(value: unknown, context: string): ExceptionEntry {
  if (!isRecord(value)) {
    fail(`${context} debe ser un objeto.`);
  }
  const expected = ['key', 'metric', 'limit', 'reason', 'expires', 'approvedBy'];
  const extra = Object.keys(value).filter((field) => !expected.includes(field));
  if (extra.length > 0) {
    fail(`${context} tiene campos desconocidos: ${extra.join(', ')}`);
  }
  for (const field of expected) {
    if (!(field in value)) {
      fail(`${context} no declara ${field}.`);
    }
  }
  if (typeof value.key !== 'string' || value.key.trim() === '') {
    fail(`${context}.key debe ser una cadena no vacía.`);
  }
  if (
    value.metric !== 'classLines' &&
    value.metric !== 'methodLines' &&
    value.metric !== 'branches' &&
    value.metric !== 'methods'
  ) {
    fail(`${context}.metric inválida: ${String(value.metric)}.`);
  }
  if (!isPositiveInteger(value.limit)) {
    fail(`${context}.limit debe ser un entero positivo.`);
  }
  if (typeof value.reason !== 'string' || value.reason.trim() === '') {
    fail(`${context}.reason debe explicar la excepción.`);
  }
  if (typeof value.approvedBy !== 'string' || value.approvedBy.trim() === '') {
    fail(`${context}.approvedBy debe identificar a quien aprobó.`);
  }
  if (
    typeof value.expires !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value.expires)
  ) {
    fail(`${context}.expires debe tener formato YYYY-MM-DD.`);
  }
  const expiresMs = Date.parse(`${value.expires}T00:00:00Z`);
  if (
    Number.isNaN(expiresMs) ||
    new Date(expiresMs).toISOString().slice(0, 10) !== value.expires
  ) {
    fail(`${context}.expires no es una fecha válida: ${value.expires}.`);
  }

  return {
    key: value.key,
    metric: value.metric,
    limit: value.limit,
    reason: value.reason,
    expires: value.expires,
    approvedBy: value.approvedBy,
  };
}

function loadBaseline(file: string): Baseline {
  if (!fs.existsSync(file)) {
    fail(
      `No existe ${file}. Genera el baseline inicial con --init (solo la primera vez).`,
    );
  }
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
  } catch (error) {
    fail(`No se pudo leer ${file}: ${(error as Error).message}`);
  }
  return parseBaseline(raw, file);
}

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function daysBetween(from: string, to: string): number {
  const fromMs = Date.parse(`${from}T00:00:00Z`);
  const toMs = Date.parse(`${to}T00:00:00Z`);
  return Math.round((toMs - fromMs) / 86_400_000);
}

function validateExceptions(
  baseline: Baseline,
  scan: ScanResult,
): { allowed: Map<string, number>; problems: string[] } {
  const allowed = new Map<string, number>();
  const problems: string[] = [];
  const today = todayUtc();

  for (const exception of baseline.exceptions) {
    const isClassKey = scan.classes.has(exception.key);
    const isMethodKey = scan.methods.has(exception.key);
    if (!isClassKey && !isMethodKey) {
      problems.push(
        `Excepción para una clave que no existe en el código: ${exception.key}`,
      );
      continue;
    }
    if (isMethodKey && exception.metric !== 'methodLines') {
      problems.push(
        `Excepción ${exception.key}: un método solo admite la métrica methodLines (recibido ${exception.metric}).`,
      );
      continue;
    }
    if (isClassKey && exception.metric === 'methodLines') {
      problems.push(
        `Excepción ${exception.key}: una clase no admite la métrica methodLines.`,
      );
      continue;
    }
    if (exception.limit <= LIMITS[exception.metric]) {
      problems.push(
        `Excepción ${exception.key} (${exception.metric}): limit=${exception.limit} no supera el límite ${LIMITS[exception.metric]}; una excepción debe ampliarlo.`,
      );
      continue;
    }
    const days = daysBetween(today, exception.expires);
    if (days < 0) {
      problems.push(
        `Excepción caducada para ${exception.key} (${exception.metric}): expiró el ${exception.expires} (hoy ${today}).`,
      );
      continue;
    }
    if (days > 30) {
      problems.push(
        `Excepción ${exception.key} (${exception.metric}): expira el ${exception.expires}, a ${days} días; el máximo es 30.`,
      );
      continue;
    }
    const allowedKey = `${exception.key}\u0000${exception.metric}`;
    if (allowed.has(allowedKey)) {
      problems.push(
        `Excepción duplicada para ${exception.key} (${exception.metric}).`,
      );
      continue;
    }
    allowed.set(allowedKey, exception.limit);
  }

  return { allowed, problems };
}

function classLimit(metric: ClassMetric): number {
  return LIMITS[LIMIT_OF_CLASS_METRIC[metric]];
}

function classValue(scanned: ScannedClass, metric: ClassMetric): number {
  return metric === 'lines'
    ? scanned.lines
    : metric === 'branches'
      ? scanned.branches
      : scanned.methods.size;
}

function classBaselineValue(
  entry: ClassBaseline,
  metric: ClassMetric,
): number {
  return entry[metric];
}

function allowedValue(
  limit: number,
  baselineValue: number | undefined,
  exceptionValue: number | undefined,
): number {
  // Una clave con baseline queda congelada en el valor registrado: cualquier
  // crecimiento falla aunque siga por debajo del límite global. Una clave sin
  // baseline parte del límite global. La excepción, si existe, amplía el techo.
  const ceiling = baselineValue !== undefined ? baselineValue : limit;
  return Math.max(ceiling, exceptionValue ?? 0);
}

function removableCeiling(
  key: string,
  metric: LimitKey,
  frozen: number,
  allowed: Map<string, number>,
): number {
  // Retirar una entrada deja la clave sujeta al límite global, así que el
  // valor actual debe caber en ese límite o en una excepción vigente, y no
  // puede superar el techo congelado salvo que la excepción lo amplíe.
  const exception = allowed.get(`${key}\u0000${metric}`) ?? 0;
  return Math.min(
    Math.max(LIMITS[metric], exception),
    Math.max(frozen, exception),
  );
}

function formatValue(metric: LimitKey, value: number): string {
  return `${METRIC_LABEL[metric]} actual=${value}`;
}

function checkExceeded(
  key: string,
  metric: LimitKey,
  value: number,
  baselineValue: number | undefined,
  exceptionValue: number | undefined,
): string | null {
  const limit = LIMITS[metric];
  const allowed = allowedValue(limit, baselineValue, exceptionValue);
  if (value <= allowed) {
    return null;
  }

  const sources: string[] = [];
  if (baselineValue !== undefined) {
    sources.push(`baseline=${baselineValue}`);
  }
  if (exceptionValue !== undefined) {
    sources.push(`excepción=${exceptionValue}`);
  }
  if (sources.length === 0) {
    sources.push('sin baseline');
  }
  const where = sources.join(', ');
  return `${key}: ${formatValue(metric, value)}, ${where} (límite ${limit}).`;
}

function validateBaselineTransition(
  base: Baseline,
  next: Baseline,
  scan: ScanResult,
  allowed: Map<string, number>,
  baseScan?: ScanResult,
): string[] {
  const problems: string[] = [];

  for (const [key, entry] of Object.entries(next.classes)) {
    const previous = base.classes[key];
    if (!previous) {
      problems.push(
        `Transición del baseline: la clase ${key} no existía en la revisión base; --update no puede añadir deuda nueva (--move solo aplica a métodos).`,
      );
      continue;
    }
    for (const metric of CLASS_METRICS) {
      if (entry[metric] > previous[metric]) {
        problems.push(
          `Transición del baseline: ${key} subió ${METRIC_LABEL[LIMIT_OF_CLASS_METRIC[metric]]} de ${previous[metric]} a ${entry[metric]} respecto a la revisión base.`,
        );
      }
    }
    if (baseScan && !baseScan.classes.has(key) && scan.classes.has(key)) {
      problems.push(
        `Transición del baseline: ${key} reutiliza el techo de una clase que ya no existía en la revisión base.`,
      );
    }
  }

  const removedMethods = Object.keys(base.methods).filter(
    (key) => !next.methods[key],
  );
  const usedSources = new Set<string>();

  for (const [key, entry] of Object.entries(next.methods)) {
    const previous = base.methods[key];
    if (previous) {
      if (entry.lines > previous.lines) {
        problems.push(
          `Transición del baseline: ${key} subió líneas de método de ${previous.lines} a ${entry.lines} respecto a la revisión base.`,
        );
      }
      if (baseScan && !baseScan.methods.has(key) && scan.methods.has(key)) {
        problems.push(
          `Transición del baseline: ${key} reutiliza el techo de un método que ya no existía en la revisión base.`,
        );
      }
      continue;
    }

    // Una clave nueva solo puede llevar techo si es el destino de un traslado
    // con el mismo valor que una clave retirada.
    const source = removedMethods.find(
      (candidate) =>
        !usedSources.has(candidate) &&
        base.methods[candidate].lines === entry.lines &&
        (!baseScan || baseScan.methods.has(candidate)) &&
        (scan.methods.get(candidate)?.lines ?? 0) <= LIMITS.methodLines,
    );
    if (!source) {
      problems.push(
        `Transición del baseline: ${key} es una entrada nueva de método sin un traslado equivalente; usa --move o extrae el método.`,
      );
      continue;
    }
    usedSources.add(source);

    if (!scan.methods.has(key)) {
      problems.push(
        `Transición del baseline: ${key} está en el baseline pero no existe en el código actual.`,
      );
    }
    if (baseScan && !baseScan.methods.has(source)) {
      problems.push(
        `Transición del baseline: ${key} se traslada desde ${source}, que no existía en la revisión base.`,
      );
    }
    const sourceStillExists = scan.methods.get(source);
    if (sourceStillExists && sourceStillExists.lines > LIMITS.methodLines) {
      problems.push(
        `Transición del baseline: ${source} sigue midiendo ${sourceStillExists.lines} líneas; un traslado exige que el origen quede como delegado bajo el límite.`,
      );
    }
  }

  // Retirar una entrada no puede servir para saltarse su techo congelado: si
  // la clase o el método sigue existiendo, debe caber en el límite global
  // (o en una excepción vigente) y no puede superar el techo retirado.
  for (const [key, entry] of Object.entries(base.classes)) {
    if (next.classes[key]) continue;
    const scanned = scan.classes.get(key);
    if (!scanned) continue;
    for (const metric of CLASS_METRICS) {
      const ceiling = removableCeiling(
        key,
        LIMIT_OF_CLASS_METRIC[metric],
        entry[metric],
        allowed,
      );
      const current = classValue(scanned, metric);
      if (current > ceiling) {
        problems.push(
          `Transición del baseline: ${key} retiró su entrada pero ${METRIC_LABEL[LIMIT_OF_CLASS_METRIC[metric]]} actual=${current} supera ${ceiling} (baseline ${entry[metric]}); no se puede retirar sin cumplir el límite global.`,
        );
      }
    }
  }

  for (const [key, entry] of Object.entries(base.methods)) {
    if (next.methods[key]) continue;
    const scanned = scan.methods.get(key);
    if (!scanned) continue;
    const ceiling = removableCeiling(
      key,
      'methodLines',
      entry.lines,
      allowed,
    );
    if (scanned.lines > ceiling) {
      problems.push(
        `Transición del baseline: ${key} retiró su entrada pero el método mide ${scanned.lines} líneas y el techo retirable es ${ceiling} (baseline ${entry.lines}); no se puede retirar sin cumplir el límite global.`,
      );
    }
  }

  return problems;
}

function runCheck(
  root: string,
  baselineFile: string,
  baseBaselineFile?: string,
  baseRoot?: string,
): number {
  const baseline = loadBaseline(baselineFile);
  const scan = scanSources(root);
  const problems: string[] = [];

  const { allowed, problems: exceptionProblems } = validateExceptions(
    baseline,
    scan,
  );
  problems.push(...exceptionProblems);

  if (baseBaselineFile) {
    const base = loadBaseline(baseBaselineFile);
    const baseScan = baseRoot ? scanSources(baseRoot) : undefined;
    problems.push(
      ...validateBaselineTransition(base, baseline, scan, allowed, baseScan),
    );
  }

  if (problems.length === 0) {
    for (const [key, scanned] of scan.classes) {
      const entry = baseline.classes[key];
      for (const metric of CLASS_METRICS) {
        const message = checkExceeded(
          key,
          LIMIT_OF_CLASS_METRIC[metric],
          classValue(scanned, metric),
          entry ? classBaselineValue(entry, metric) : undefined,
          allowed.get(`${key}\u0000${LIMIT_OF_CLASS_METRIC[metric]}`),
        );
        if (message) {
          problems.push(message);
        }
      }
    }

    for (const [key, scanned] of scan.methods) {
      const entry = baseline.methods[key];
      const message = checkExceeded(
        key,
        'methodLines',
        scanned.lines,
        entry?.lines,
        allowed.get(`${key}\u0000methodLines`),
      );
      if (message) {
        problems.push(message);
      }
    }
  }

  const staleClasses = Object.keys(baseline.classes).filter(
    (key) => !scan.classes.has(key),
  );
  const staleMethods = Object.keys(baseline.methods).filter(
    (key) => !scan.methods.has(key),
  );

  console.log(
    `Presupuesto de arquitectura: ${scan.classes.size} clases, ${scan.methods.size} métodos, ${Object.keys(baseline.classes).length + Object.keys(baseline.methods).length} entradas de baseline, ${baseline.exceptions.length} excepciones.`,
  );
  for (const key of [...staleClasses, ...staleMethods].sort(compareKeys)) {
    console.warn(
      `Aviso: entrada obsoleta en el baseline (la clave ya no existe): ${key}. Ejecuta --update para retirarla.`,
    );
  }

  if (problems.length > 0) {
    for (const problem of problems.sort(compareKeys)) {
      console.error(`ERROR: ${problem}`);
    }
    console.error(
      `Presupuesto de arquitectura: ${problems.length} violación(es).`,
    );
    return 1;
  }

  console.log('Presupuesto de arquitectura: OK, sin violaciones.');
  return 0;
}

function updateBaseline(root: string, baselineFile: string): number {
  const baseline = loadBaseline(baselineFile);
  const scan = scanSources(root);
  const { allowed, problems: exceptionProblems } = validateExceptions(
    baseline,
    scan,
  );
  const problems: string[] = [...exceptionProblems];
  const removed: string[] = [];
  const lowered: string[] = [];

  const nextClasses = new Map<string, ClassBaseline>();
  for (const [key, entry] of Object.entries(baseline.classes)) {
    const scanned = scan.classes.get(key);
    if (!scanned) {
      removed.push(key);
      continue;
    }
    for (const metric of CLASS_METRICS) {
      const current = classValue(scanned, metric);
      const previous = classBaselineValue(entry, metric);
      if (current > previous) {
        problems.push(
          `${key}: ${METRIC_LABEL[LIMIT_OF_CLASS_METRIC[metric]]} subió de ${previous} a ${current}; --update solo puede bajar valores.`,
        );
      }
    }
    const complies =
      scanned.lines <= LIMITS.classLines &&
      scanned.branches <= LIMITS.branches &&
      scanned.methods.size <= LIMITS.methods;
    if (complies) {
      removed.push(key);
      continue;
    }
    if (
      scanned.lines !== entry.lines ||
      scanned.branches !== entry.branches ||
      scanned.methods.size !== entry.methods
    ) {
      lowered.push(key);
    }
    nextClasses.set(key, {
      lines: scanned.lines,
      branches: scanned.branches,
      methods: scanned.methods.size,
    });
  }

  const nextMethods = new Map<string, MethodBaseline>();
  for (const [key, entry] of Object.entries(baseline.methods)) {
    const scanned = scan.methods.get(key);
    if (!scanned) {
      removed.push(key);
      continue;
    }
    if (scanned.lines > entry.lines) {
      problems.push(
        `${key}: líneas de método subieron de ${entry.lines} a ${scanned.lines}; --update solo puede bajar valores.`,
      );
    }
    if (scanned.lines <= LIMITS.methodLines) {
      removed.push(key);
      continue;
    }
    if (scanned.lines !== entry.lines) {
      lowered.push(key);
    }
    nextMethods.set(key, { lines: scanned.lines });
  }

  // Una clave nueva que ya nace por encima del límite no entra al baseline:
  // el ratchet no puede aceptar deuda nueva. Debe extraerse o justificarse con
  // una excepción aprobada.
  for (const [key, scanned] of scan.classes) {
    if (baseline.classes[key]) {
      continue;
    }
    for (const metric of CLASS_METRICS) {
      const limitKey = LIMIT_OF_CLASS_METRIC[metric];
      const limit = classLimit(metric);
      const value = classValue(scanned, metric);
      const exceptionValue = allowed.get(`${key}\u0000${limitKey}`);
      const max = allowedValue(limit, undefined, exceptionValue);
      if (value > max) {
        problems.push(
          `${key}: ${formatValue(limitKey, value)} supera el límite ${limit} y no está en el baseline; --update no puede añadir deuda nueva. Extrae un colaborador o abre una excepción aprobada.`,
        );
      }
    }
  }
  for (const [key, scanned] of scan.methods) {
    if (baseline.methods[key]) {
      continue;
    }
    const exceptionValue = allowed.get(`${key}\u0000methodLines`);
    const max = allowedValue(LIMITS.methodLines, undefined, exceptionValue);
    if (scanned.lines > max) {
      problems.push(
        `${key}: líneas de método actual=${scanned.lines} supera el límite ${LIMITS.methodLines} y no está en el baseline; --update no puede añadir deuda nueva. Extrae un colaborador o abre una excepción.`,
      );
    }
  }

  if (problems.length > 0) {
    for (const problem of problems.sort(compareKeys)) {
      console.error(`ERROR: ${problem}`);
    }
    console.error('--update no escribió el baseline.');
    return 1;
  }

  writeBaseline(baselineFile, {
    ...baseline,
    classes: sortedRecord(nextClasses),
    methods: sortedRecord(nextMethods),
  });
  console.log(
    `Baseline actualizado: ${removed.length} entrada(s) retirada(s), ${lowered.length} entrada(s) con valores más bajos.`,
  );
  for (const key of removed.sort(compareKeys)) {
    console.log(`  retirada: ${key}`);
  }
  return 0;
}

function runInit(root: string, baselineFile: string): number {
  if (fs.existsSync(baselineFile)) {
    fail(
      `Ya existe ${baselineFile}. --init solo genera el baseline inicial; usa --update para bajarlo o --move en una extracción.`,
    );
  }
  const scan = scanSources(root);
  const classes = new Map<string, ClassBaseline>();
  const methods = new Map<string, MethodBaseline>();

  for (const [key, scanned] of scan.classes) {
    if (
      scanned.lines > LIMITS.classLines ||
      scanned.branches > LIMITS.branches ||
      scanned.methods.size > LIMITS.methods
    ) {
      classes.set(key, {
        lines: scanned.lines,
        branches: scanned.branches,
        methods: scanned.methods.size,
      });
    }
  }
  for (const [key, scanned] of scan.methods) {
    if (scanned.lines > LIMITS.methodLines) {
      methods.set(key, { lines: scanned.lines });
    }
  }

  writeBaseline(baselineFile, {
    version: BASELINE_VERSION,
    generatedBy: BASELINE_GENERATED_BY,
    limits: { ...LIMITS },
    classes: sortedRecord(classes),
    methods: sortedRecord(methods),
    exceptions: [],
  });
  console.log(
    `Baseline inicial generado: ${classes.size} clase(s) y ${methods.size} método(s) por encima del límite.`,
  );
  return 0;
}

function writeBaseline(file: string, baseline: Baseline): void {
  const serialized = {
    version: BASELINE_VERSION,
    generatedBy: baseline.generatedBy,
    limits: { ...LIMITS },
    classes: sortedRecord(Object.entries(baseline.classes)),
    methods: sortedRecord(Object.entries(baseline.methods)),
    exceptions: baseline.exceptions,
  };
  fs.writeFileSync(file, `${JSON.stringify(serialized, null, 2)}\n`, 'utf8');
}

function resolveKey(
  shortOrFull: string,
  candidates: Iterable<string>,
  kind: 'clase' | 'método',
): string {
  if (shortOrFull.includes('#')) {
    return shortOrFull;
  }
  const matches = [...candidates].filter((key) =>
    key.endsWith(`#${shortOrFull}`),
  );
  if (matches.length === 1) {
    return matches[0];
  }
  if (matches.length === 0) {
    fail(
      `No se encontró ${kind} ${shortOrFull}. Usa la clave completa archivo#Clase.metodo.`,
    );
  }
  fail(
    `${kind} ${shortOrFull} es ambiguo: ${matches.sort(compareKeys).join(', ')}. Usa la clave completa.`,
  );
}

function runMove(root: string, baselineFile: string, move: string): number {
  const parts = move.split('->').map((part) => part.trim());
  if (parts.length !== 2 || parts.some((part) => part === '')) {
    fail(
      "Formato de --move inválido. Usa 'Clase.metodo -> OtraClase.metodo' o 'archivo#Clase.metodo -> archivo#OtraClase.metodo'.",
    );
  }

  const baseline = loadBaseline(baselineFile);
  const scan = scanSources(root);
  const sourceKey = resolveKey(
    parts[0],
    Object.keys(baseline.methods),
    'método',
  );
  const targetKey = resolveKey(parts[1], scan.methods.keys(), 'método');

  const sourceEntry = baseline.methods[sourceKey];
  if (!sourceEntry) {
    fail(
      `--move: ${sourceKey} no está en el baseline; no hay valor que trasladar.`,
    );
  }
  if (sourceKey === targetKey) {
    fail('--move: la clave origen y destino son la misma.');
  }
  if (baseline.methods[targetKey]) {
    fail(`--move: ${targetKey} ya tiene una entrada en el baseline.`);
  }
  const sourceStillExists = scan.methods.get(sourceKey);
  if (sourceStillExists && sourceStillExists.lines > LIMITS.methodLines) {
    fail(
      `--move: ${sourceKey} todavía existe y mide ${sourceStillExists.lines} líneas (límite ${LIMITS.methodLines}); reduce el método original a un delegado antes de trasladar la entrada.`,
    );
  }
  const target = scan.methods.get(targetKey);
  if (!target) {
    fail(`--move: ${targetKey} no existe en el código.`);
  }
  if (target.lines > sourceEntry.lines) {
    fail(
      `--move: ${targetKey} mide ${target.lines} líneas, más que las ${sourceEntry.lines} que se trasladan; la extracción no puede crecer.`,
    );
  }

  const methods = { ...baseline.methods };
  delete methods[sourceKey];
  methods[targetKey] = { lines: sourceEntry.lines };
  // Si la clave origen desapareció, su excepción ya no aplica. Si queda un
  // delegado con esa clave, se conserva. La aprobación nunca viaja al destino.
  const exceptions = baseline.exceptions.filter(
    (exception) => exception.key !== sourceKey || scan.methods.has(sourceKey),
  );
  writeBaseline(baselineFile, {
    ...baseline,
    methods: sortedRecord(Object.entries(methods)),
    exceptions,
  });
  console.log(
    `Baseline: ${sourceKey} trasladado a ${targetKey} conservando ${sourceEntry.lines} líneas.`,
  );
  return 0;
}

function printUsage(): void {
  console.log(`Uso: npx ts-node scripts/ci/check-architecture.ts <modo>

Modos:
  --check   Falla si una clave supera su baseline o si una clave nueva supera el límite.
            Con --base <archivo> compara la transición contra el baseline de la
            revisión base; con --base-root <dir> además detecta la reutilización
            de claves obsoletas escaneando las fuentes de esa revisión.
  --update  Baja valores del baseline y retira claves que ya cumplen o no existen. Nunca sube.
  --init    Genera el baseline inicial. Solo si architecture-baseline.json no existe.
  --move 'Origen -> Destino'
            Traslada una entrada de método conservando su valor (extracciones).
`);
}

function main(): number {
  const root = path.resolve(__dirname, '..', '..');
  const baselineFile = path.join(root, 'architecture-baseline.json');
  const args = process.argv.slice(2);

  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    printUsage();
    return args.length === 0 ? 1 : 0;
  }

  const mode = args[0];
  try {
    switch (mode) {
      case '--check': {
        let baseBaselineFile: string | undefined;
        let baseRoot: string | undefined;
        const rest = args.slice(1);
        for (let index = 0; index < rest.length; index += 1) {
          const arg = rest[index];
          if (arg === '--base') {
            const value = rest[index + 1];
            if (!value) fail('--base requiere la ruta del baseline base.');
            baseBaselineFile = value;
            index += 1;
          } else if (arg === '--base-root') {
            const value = rest[index + 1];
            if (!value) fail('--base-root requiere la ruta del checkout base.');
            baseRoot = value;
            index += 1;
          } else {
            fail(`--check no acepta el argumento: ${arg}.`);
          }
        }
        if (baseRoot && !baseBaselineFile) {
          fail('--base-root requiere --base para comparar la transición.');
        }
        return runCheck(root, baselineFile, baseBaselineFile, baseRoot);
      }
      case '--update':
        if (args.length !== 1) {
          fail('--update no acepta argumentos adicionales.');
        }
        return updateBaseline(root, baselineFile);
      case '--init':
        if (args.length !== 1) {
          fail('--init no acepta argumentos adicionales.');
        }
        return runInit(root, baselineFile);
      case '--move':
        if (args.length !== 2) {
          fail("--move requiere un argumento: 'Origen -> Destino'.");
        }
        return runMove(root, baselineFile, args[1]);
      default:
        printUsage();
        fail(`Modo desconocido: ${mode}.`);
    }
  } catch (error) {
    if (error instanceof ArchitectureError) {
      console.error(`ERROR: ${error.message}`);
      return 1;
    }
    throw error;
  }
}

if (require.main === module) {
  process.exitCode = main();
}
