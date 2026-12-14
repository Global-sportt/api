import type {
  XlsxCellValue,
  XlsxColumn,
  XlsxMoneyCell,
} from '@/common/export/xlsx';
import { localDateOf, localTimeOf } from './credits-range';
import type { CreditListItemDto } from './credits.types';

/**
 * Columnas del export de créditos. El orden es parte del contrato publicado:
 * cliente, cédula, reserva, fecha, horario, valor, abonado, saldo y estado.
 * Fecha se escribe como fecha real de Excel y los importes como números con
 * formato; nunca como texto.
 */
export const creditExportColumns: readonly XlsxColumn[] = [
  { header: 'Cliente', kind: 'text', width: 28 },
  { header: 'Cédula', kind: 'text', width: 18 },
  { header: 'Reserva', kind: 'text', width: 16 },
  { header: 'Fecha', kind: 'date', width: 12 },
  { header: 'Horario', kind: 'text', width: 14 },
  { header: 'Valor', kind: 'money', width: 16 },
  { header: 'Abonado', kind: 'money', width: 16 },
  { header: 'Saldo', kind: 'money', width: 16 },
  { header: 'Estado', kind: 'text', width: 12 },
];

const fractionDigitsCache = new Map<string, number>();

export function buildCreditExportRows(
  credits: readonly CreditListItemDto[],
  timezone: string,
): XlsxCellValue[][] {
  return credits.map((credit) => {
    const startsAt = new Date(credit.startsAt);
    const endsAt = new Date(credit.endsAt);

    return [
      credit.debtor.name ?? 'Sin nombre',
      credit.debtor.nationalId ?? '',
      credit.bookingPublicCode,
      { date: localDateOf(startsAt, timezone) },
      `${localTimeOf(startsAt, timezone)}–${localTimeOf(endsAt, timezone)}`,
      moneyCell(credit.totalMinor, credit.currency),
      moneyCell(credit.paidMinor, credit.currency),
      moneyCell(credit.balanceMinor, credit.currency),
      credit.status === 'paid' ? 'Pagado' : 'Pendiente',
    ];
  });
}

/**
 * Convierte unidades menores a la unidad mayor que muestra la hoja. La
 * cantidad de decimales sale de `Intl` para la moneda, igual que el formato de
 * importes que usa el resto de la API.
 */
export function minorToMajor(minor: string, currency: string): number {
  const digits = fractionDigits(currency);
  return Number(minor) / 10 ** digits;
}

/**
 * Celda de importe: el valor en la unidad mayor y los decimales de la moneda,
 * para que la hoja escriba y muestre exactamente esos decimales (COP entero,
 * USD dos, etc.) en lugar de forzar dos en todas las monedas.
 */
export function moneyCell(minor: string, currency: string): XlsxMoneyCell {
  return {
    amount: minorToMajor(minor, currency),
    decimals: fractionDigits(currency),
  };
}

function fractionDigits(currency: string): number {
  const cached = fractionDigitsCache.get(currency);
  if (cached !== undefined) return cached;

  const digits =
    new Intl.NumberFormat('es-CO', { style: 'currency', currency })
      .resolvedOptions().maximumFractionDigits ?? 2;
  fractionDigitsCache.set(currency, digits);
  return digits;
}
