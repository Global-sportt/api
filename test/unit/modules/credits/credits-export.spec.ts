import { inflateRawSync } from 'node:zlib';
import { CreditStatus } from '@prisma/client';
import { buildXlsx } from '@/common/export/xlsx';
import {
  buildCreditExportRows,
  creditExportColumns,
  minorToMajor,
  moneyCell,
} from '@/modules/credits/credits-export';
import type { CreditListItemDto } from '@/modules/credits/credits.types';
import { BOOKING_ID, COURT_NAME, CREDIT_ID, CURRENCY, DEBTOR_DISPLAY_NAME, DEBTOR_ID, DEBTOR_NATIONAL_ID, ESTABLISHMENT_ID, FOREIGN_CURRENCY, TIMEZONE } from './mocks/credit-fixtures';



function credit(overrides: Partial<CreditListItemDto> = {}): CreditListItemDto {
  return {
    id: CREDIT_ID,
    establishmentId: ESTABLISHMENT_ID,
    bookingId: BOOKING_ID,
    bookingPublicCode: 'BK-0001',
    debtor: {
      userId: DEBTOR_ID,
      name: DEBTOR_DISPLAY_NAME,
      nationalId: DEBTOR_NATIONAL_ID,
    },
    space: { id: 'space-1', name: COURT_NAME },
    startsAt: '2026-12-10T15:00:00.000Z',
    endsAt: '2026-12-10T16:00:00.000Z',
    totalMinor: '125050',
    paidMinor: '50000',
    balanceMinor: '75050',
    currency: CURRENCY,
    status: CreditStatus.open,
    createdAt: '2026-12-02T18:30:00.000Z',
    closedAt: null,
    ...overrides,
  };
}

describe('credits export', () => {
  it('mapea fecha y horario locales, importes numéricos y estado', () => {
    const rows = buildCreditExportRows([credit()], TIMEZONE);
    const cop = (amount: number) => ({ amount, decimals: 0 });

    expect(rows).toEqual([
      [
        DEBTOR_DISPLAY_NAME,
        DEBTOR_NATIONAL_ID,
        'BK-0001',
        { date: '2026-12-10' },
        '10:00–11:00',
        cop(125050),
        cop(50000),
        cop(75050),
        'Pendiente',
      ],
    ]);
  });

  it('rotula el crédito cerrado como Pagado', () => {
    const [row] = buildCreditExportRows(
      [credit({ status: CreditStatus.paid, paidMinor: '125050', balanceMinor: '0' })],
      TIMEZONE,
    );

    expect(row[6]).toEqual({ amount: 125050, decimals: 0 });
    expect(row[7]).toEqual({ amount: 0, decimals: 0 });
    expect(row[8]).toBe('Pagado');
  });

  it('neutraliza fórmulas inyectadas en nombre y cédula', () => {
    const buffer = buildXlsx({
      sheetName: 'Créditos',
      columns: creditExportColumns,
      rows: buildCreditExportRows(
        [
          credit({
            debtor: {
              userId: DEBTOR_ID,
              name: '=HYPERLINK("http://evil.example")',
              nationalId: '00123',
            },
          }),
        ],
        TIMEZONE,
      ),
    });

    const sheet = readZipEntry(buffer, 'xl/worksheets/sheet1.xml');
    expect(sheet).toContain('&apos;=HYPERLINK');
    expect(sheet).toContain('00123');
    expect(sheet).not.toContain('<f>');
    // COP no tiene decimales: 125050 se escribe entero con formato `#,##0`.
    expect(sheet).toContain('<v>125050</v>');
    expect(sheet).toContain('<v>46366</v>');
  });

  it('escribe una moneda con decimales sin redondear el importe', () => {
    const buffer = buildXlsx({
      sheetName: 'Créditos',
      columns: creditExportColumns,
      rows: buildCreditExportRows(
        [credit({ currency: FOREIGN_CURRENCY, totalMinor: '125050', paidMinor: '50000', balanceMinor: '75050' })],
        TIMEZONE,
      ),
    });

    const sheet = readZipEntry(buffer, 'xl/worksheets/sheet1.xml');
    expect(sheet).toContain('<v>1250.50</v>');
    expect(sheet).toContain('<v>500.00</v>');
    expect(sheet).toContain('<v>750.50</v>');
  });

  it('convierte unidades menores según los decimales de la moneda', () => {
    expect(minorToMajor('125050', CURRENCY)).toBe(125050);
    expect(minorToMajor('125050', FOREIGN_CURRENCY)).toBe(1250.5);
    expect(minorToMajor('0', CURRENCY)).toBe(0);
    expect(moneyCell('125050', CURRENCY)).toEqual({ amount: 125050, decimals: 0 });
    expect(moneyCell('125050', FOREIGN_CURRENCY)).toEqual({ amount: 1250.5, decimals: 2 });
  });
});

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
