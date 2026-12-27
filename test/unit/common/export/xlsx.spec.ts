import { inflateRawSync } from 'node:zlib';
import {
  buildXlsx,
  excelDateSerial,
  sanitizeSpreadsheetText,
} from '@/common/export/xlsx';

function readZipEntry(buffer: Buffer, name: string): string {
  let offset = 0;

  while (offset + 30 <= buffer.length) {
    if (buffer.readUInt32LE(offset) !== 0x04034b50) break;

    const method = buffer.readUInt16LE(offset + 8);
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const nameLength = buffer.readUInt16LE(offset + 26);
    const extraLength = buffer.readUInt16LE(offset + 28);
    const entryName = buffer
      .subarray(offset + 30, offset + 30 + nameLength)
      .toString('utf8');
    const dataStart = offset + 30 + nameLength + extraLength;
    const data = buffer.subarray(dataStart, dataStart + compressedSize);

    if (entryName === name) {
      return (method === 8 ? inflateRawSync(data) : data).toString('utf8');
    }

    offset = dataStart + compressedSize;
  }

  throw new Error(`Entrada ZIP no encontrada: ${name}`);
}

describe('buildXlsx', () => {
  it('genera un paquete OOXML real con fecha y moneda numéricas', () => {
    const buffer = buildXlsx({
      sheetName: 'Créditos',
      columns: [
        { header: 'Cliente', kind: 'text' },
        { header: 'Fecha', kind: 'date' },
        { header: 'Valor', kind: 'money' },
      ],
      rows: [['Ana', { date: '2024-01-01' }, 1250.5]],
    });

    expect(buffer.subarray(0, 2).toString('utf8')).toBe('PK');
    expect(readZipEntry(buffer, '[Content_Types].xml')).toContain(
      'spreadsheetml.sheet.main+xml',
    );
    expect(readZipEntry(buffer, 'xl/workbook.xml')).toContain(
      'name="Créditos"',
    );

    const sheet = readZipEntry(buffer, 'xl/worksheets/sheet1.xml');
    expect(sheet).toContain('<t xml:space="preserve">Ana</t>');
    expect(sheet).toContain('<c r="B2" s="1"><v>45292</v></c>');
    expect(sheet).toContain('<c r="C2" s="2"><v>1250.50</v></c>');
    expect(sheet).not.toContain('<f>');
  });

  it('escribe el importe con los decimales de su moneda, sin redondearlo', () => {
    const buffer = buildXlsx({
      sheetName: 'Importes',
      columns: [
        { header: 'COP', kind: 'money' },
        { header: 'USD', kind: 'money' },
        { header: 'KWD', kind: 'money' },
      ],
      rows: [
        [
          { amount: 125050, decimals: 0 },
          { amount: 1250.5, decimals: 2 },
          { amount: 12.345, decimals: 3 },
        ],
      ],
    });

    const sheet = readZipEntry(buffer, 'xl/worksheets/sheet1.xml');
    // COP no tiene decimales: el formato `#,##0` (estilo 4) no inventa un .00.
    expect(sheet).toContain('<c r="A2" s="4"><v>125050</v></c>');
    expect(sheet).toContain('<c r="B2" s="2"><v>1250.50</v></c>');
    // KWD tiene tres: se conservan en el valor guardado y en el formato.
    expect(sheet).toContain('<c r="C2" s="6"><v>12.345</v></c>');
  });

  it('escribir un importe con decimales no válidos cae a dos decimales', () => {
    const buffer = buildXlsx({
      sheetName: 'Importes',
      columns: [{ header: 'Valor', kind: 'money' }],
      rows: [[{ amount: 10, decimals: 9 }]],
    });

    expect(readZipEntry(buffer, 'xl/worksheets/sheet1.xml')).toContain(
      '<c r="A2" s="2"><v>10.00</v></c>',
    );
  });

  it('neutraliza fórmulas y elimina caracteres de control', () => {
    for (const value of ['=1+1', '+SUM(A1)', '-2+3', '@cmd', '\tTAB', '\rCR']) {
      expect(sanitizeSpreadsheetText(value)).toBe(`'${value}`);
    }
    expect(sanitizeSpreadsheetText('Ana\u0000\u0007Pérez')).toBe('AnaPérez');
    // Caracteres que XML 1.0 no admite: surrogate suelto y U+FFFE.
    expect(sanitizeSpreadsheetText('Ana\uD800Pérez\uFFFE')).toBe('AnaPérez');
    // Los caracteres fuera del BMP (emoji) sí son válidos y se conservan.
    expect(sanitizeSpreadsheetText('Ana 🎾 Pérez')).toBe('Ana 🎾 Pérez');

    const buffer = buildXlsx({
      sheetName: 'Hoja\u0007',
      columns: [{ header: 'Cliente', kind: 'text' }],
      rows: [['=HYPERLINK("http://evil.example")']],
    });
    const sheet = readZipEntry(buffer, 'xl/worksheets/sheet1.xml');
    // El nombre de la hoja viaja en workbook.xml: un carácter de control ahí
    // invalida el paquete completo.
    expect(readZipEntry(buffer, 'xl/workbook.xml')).toContain('name="Hoja"');

    expect(sheet).toContain('&apos;=HYPERLINK');
    expect(sheet).not.toContain('<f>');
  });

  it('filtra los code points inválidos de XML 1.0 conservando los válidos', () => {
    // Controles C0 fuera de tabulador/salto de línea/retorno de carro.
    const rejected = ['\u0000', '\u0001', '\u0008', '\u000b', '\u000c', '\u001f'];
    for (const character of rejected) {
      expect(sanitizeSpreadsheetText(`Ana${character}Pérez`)).toBe('AnaPérez');
    }

    // Tabulador, salto de línea y retorno de carro interiores se conservan.
    expect(sanitizeSpreadsheetText('Ana\tPérez\nDos\rTres')).toBe(
      'Ana\tPérez\nDos\rTres',
    );
    // 0x7F (DEL) y los no-caracteres U+FFFE/U+FFFF: el primero es válido en
    // XML 1.0 y los segundos no.
    expect(sanitizeSpreadsheetText('Ana\u007fPérez')).toBe('Ana\u007fPérez');
    expect(sanitizeSpreadsheetText('Ana\uFFFE\uFFFFPérez')).toBe('AnaPérez');

    // Surrogates aislados en cualquier posición, incluido el final.
    expect(sanitizeSpreadsheetText('\uD800Ana')).toBe('Ana');
    expect(sanitizeSpreadsheetText('Ana\uDC00')).toBe('Ana');

    // Emoji (par surrogate completo) y el último code point válido.
    expect(sanitizeSpreadsheetText('Ana 🎾\u{10FFFF}Pérez')).toBe(
      'Ana 🎾\u{10FFFF}Pérez',
    );
  });

  it('serializa fechas con el calendario de Excel', () => {
    expect(excelDateSerial('2024-01-01')).toBe(45292);
    expect(excelDateSerial('1900-01-01')).toBe(2);
    expect(() => excelDateSerial('2024-02-30')).toThrow('Fecha inválida');
    expect(() => excelDateSerial('01/02/2024')).toThrow('Fecha inválida');
  });

  it('rechaza hojas sin columnas', () => {
    expect(() =>
      buildXlsx({ sheetName: 'Vacía', columns: [], rows: [] }),
    ).toThrow('al menos una columna');
  });
});
