import { deflateRawSync } from 'node:zlib';

/**
 * Generador XLSX mínimo sin dependencias.
 *
 * Escribe un paquete OOXML real (ZIP + workbook + worksheet + styles) con
 * celdas `inlineStr` para texto, `<v>` numérico para importes y fechas, y
 * formatos de número reales (`yyyy-mm-dd`, `#,##0.00`). No usa fórmulas: una
 * cadena que empiece por `=`, `+`, `-`, `@`, tabulador o retorno de carro se
 * neutraliza con un apóstrofo para que una hoja exportada no se convierta en
 * fórmula al abrirla o reimportarla.
 */

export type XlsxColumnKind = 'text' | 'date' | 'money' | 'number';

export interface XlsxColumn {
  header: string;
  kind: XlsxColumnKind;
  /** Ancho en caracteres; por defecto 18. */
  width?: number;
}

export type XlsxCellValue =
  | string
  | number
  | null
  | undefined
  | { date: string };

export interface XlsxSheetInput {
  sheetName: string;
  columns: readonly XlsxColumn[];
  rows: readonly (readonly XlsxCellValue[])[];
}

const STYLE_DEFAULT = 0;
const STYLE_DATE = 1;
const STYLE_MONEY = 2;
const STYLE_HEADER = 3;

const MAX_SHEET_NAME_LENGTH = 31;
const ZIP_DOS_DATE_1980_01_01 = 0x0021;
const ZIP_UTF8_FLAG = 0x0800;

const CRC_TABLE = buildCrcTable();

export function buildXlsx(input: XlsxSheetInput): Buffer {
  if (input.columns.length === 0) {
    throw new Error('La hoja XLSX necesita al menos una columna.');
  }

  const sheetName = sanitizeSheetName(input.sheetName);
  const sheetXml = buildWorksheetXml(input);
  const files: ZipEntry[] = [
    {
      name: '[Content_Types].xml',
      data: Buffer.from(CONTENT_TYPES_XML, 'utf8'),
    },
    { name: '_rels/.rels', data: Buffer.from(ROOT_RELS_XML, 'utf8') },
    {
      name: 'xl/workbook.xml',
      data: Buffer.from(workbookXml(sheetName), 'utf8'),
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: Buffer.from(WORKBOOK_RELS_XML, 'utf8'),
    },
    { name: 'xl/styles.xml', data: Buffer.from(STYLES_XML, 'utf8') },
    { name: 'xl/worksheets/sheet1.xml', data: Buffer.from(sheetXml, 'utf8') },
  ];

  return zip(files);
}

/**
 * Neutraliza una cadena para que nunca sea interpretada como fórmula. Se aplica
 * a todo texto exportado, incluidos nombres y cédulas.
 */
export function sanitizeSpreadsheetText(value: string): string {
  const withoutControlCharacters = value.replace(
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,
    '',
  );

  return /^[=+\-@\t\r]/.test(withoutControlCharacters)
    ? `'${withoutControlCharacters}`
    : withoutControlCharacters;
}

export function excelDateSerial(date: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) {
    throw new Error(`Fecha inválida para XLSX: ${date}. Se espera YYYY-MM-DD.`);
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    throw new Error(`Fecha inválida para XLSX: ${date}.`);
  }

  // 1899-12-30 es el día 0 del calendario de Excel (incluye el bug del 1900).
  return Math.floor(probe.getTime() / 86_400_000) + 25_569;
}

function buildWorksheetXml(input: XlsxSheetInput): string {
  const widths = input.columns
    .map(
      (column, index) =>
        `<col min="${index + 1}" max="${index + 1}" width="${column.width ?? 18}" customWidth="1"/>`,
    )
    .join('');

  const headerRow = `<row r="1">${input.columns
    .map(
      (column, index) =>
        `<c r="${cellReference(index, 1)}" s="${STYLE_HEADER}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(
          sanitizeSpreadsheetText(column.header),
        )}</t></is></c>`,
    )
    .join('')}</row>`;

  const dataRows = input.rows
    .map((row, rowIndex) => {
      const rowNumber = rowIndex + 2;
      const cells = input.columns
        .map((column, columnIndex) => {
          const value = row[columnIndex];
          return buildCell(column, value, columnIndex, rowNumber);
        })
        .join('');

      return `<row r="${rowNumber}">${cells}</row>`;
    })
    .join('');

  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<sheetViews><sheetView workbookViewId="0"/></sheetViews>' +
    (widths ? `<cols>${widths}</cols>` : '') +
    `<sheetData>${headerRow}${dataRows}</sheetData>` +
    '</worksheet>'
  );
}

function buildCell(
  column: XlsxColumn,
  value: XlsxCellValue,
  columnIndex: number,
  rowNumber: number,
): string {
  const reference = cellReference(columnIndex, rowNumber);

  if (value === null || value === undefined) {
    return `<c r="${reference}"/>`;
  }

  if (column.kind === 'date') {
    const date = typeof value === 'object' && 'date' in value ? value.date : null;
    if (!date) return `<c r="${reference}"/>`;
    return `<c r="${reference}" s="${STYLE_DATE}"><v>${excelDateSerial(date)}</v></c>`;
  }

  if (column.kind === 'money' || column.kind === 'number') {
    const numeric = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(numeric)) {
      throw new Error(`Valor numérico inválido para XLSX en ${reference}.`);
    }
    const style = column.kind === 'money' ? STYLE_MONEY : STYLE_DEFAULT;
    const rendered =
      column.kind === 'money' ? numeric.toFixed(2) : String(numeric);
    return `<c r="${reference}" s="${style}"><v>${rendered}</v></c>`;
  }

  const text =
    typeof value === 'object' && 'date' in value
      ? value.date
      : typeof value === 'number'
        ? String(value)
        : value;

  return `<c r="${reference}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(
    sanitizeSpreadsheetText(text),
  )}</t></is></c>`;
}

function cellReference(columnIndex: number, rowNumber: number): string {
  let index = columnIndex + 1;
  let letters = '';

  while (index > 0) {
    const remainder = (index - 1) % 26;
    letters = String.fromCharCode(65 + remainder) + letters;
    index = Math.floor((index - 1) / 26);
  }

  return `${letters}${rowNumber}`;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function sanitizeSheetName(value: string): string {
  const cleaned = value.replace(/[\[\]:*?/\\]/g, ' ').trim();
  const safe = cleaned.length > 0 ? cleaned : 'Hoja1';
  return safe.slice(0, MAX_SHEET_NAME_LENGTH);
}

function workbookXml(sheetName: string): string {
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    '<workbookPr/>' +
    `<sheets><sheet name="${escapeXml(sheetName)}" sheetId="1" r:id="rId1"/></sheets>` +
    '</workbook>'
  );
}

interface ZipEntry {
  name: string;
  data: Buffer;
}

function zip(entries: readonly ZipEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const compressed = deflateRawSync(entry.data, { level: 9 });
    const crc = crc32(entry.data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(ZIP_UTF8_FLAG, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(ZIP_DOS_DATE_1980_01_01, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);

    localParts.push(local, name, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(ZIP_UTF8_FLAG, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(ZIP_DOS_DATE_1980_01_01, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);

    centralParts.push(central, name);
    offset += local.length + name.length + compressed.length;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirectory, end]);
}

function buildCrcTable(): Uint32Array {
  const table = new Uint32Array(256);

  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }

  return table;
}

function crc32(data: Buffer): number {
  let crc = 0xffffffff;

  for (const byte of data) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }

  return (crc ^ 0xffffffff) >>> 0;
}

const CONTENT_TYPES_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
  '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
  '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
  '</Types>';

const ROOT_RELS_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
  '</Relationships>';

const WORKBOOK_RELS_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
  '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
  '</Relationships>';

const STYLES_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
  '<numFmts count="2">' +
  '<numFmt numFmtId="164" formatCode="yyyy-mm-dd"/>' +
  '<numFmt numFmtId="165" formatCode="#,##0.00"/>' +
  '</numFmts>' +
  '<fonts count="2">' +
  '<font><sz val="11"/><name val="Calibri"/><family val="2"/></font>' +
  '<font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font>' +
  '</fonts>' +
  '<fills count="2">' +
  '<fill><patternFill patternType="none"/></fill>' +
  '<fill><patternFill patternType="gray125"/></fill>' +
  '</fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="4">' +
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
  '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
  '<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
  '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
  '</cellXfs>' +
  '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
  '</styleSheet>';
