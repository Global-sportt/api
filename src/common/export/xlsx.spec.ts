import { inflateRawSync } from 'node:zlib';
import {
  buildXlsx,
  excelDateSerial,
  sanitizeSpreadsheetText,
} from './xlsx';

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

  it('neutraliza fórmulas y elimina caracteres de control', () => {
    for (const value of ['=1+1', '+SUM(A1)', '-2+3', '@cmd', '\tTAB', '\rCR']) {
      expect(sanitizeSpreadsheetText(value)).toBe(`'${value}`);
    }
    expect(sanitizeSpreadsheetText('Ana\u0000\u0007Pérez')).toBe('AnaPérez');

    const buffer = buildXlsx({
      sheetName: 'Hoja',
      columns: [{ header: 'Cliente', kind: 'text' }],
      rows: [['=HYPERLINK("http://evil.example")']],
    });
    const sheet = readZipEntry(buffer, 'xl/worksheets/sheet1.xml');

    expect(sheet).toContain('&apos;=HYPERLINK');
    expect(sheet).not.toContain('<f>');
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
