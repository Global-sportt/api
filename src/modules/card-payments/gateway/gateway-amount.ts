import { currencyExponent } from '@/common/payments/card-totals';

/**
 * Importe que viaja en un aviso o en un registro del proveedor, leído sin coma
 * flotante.
 *
 * `x_amount` llega en unidades mayores (`106827.18`) y el exponente de la
 * moneda decide cuántos decimales son representables (0 para COP, 2 para el
 * resto). La conversión se hace sobre el texto, no con `Number`/`Math.round`:
 *
 * - los ceros finales no cambian el importe (`106827.00` y `106827.000` son
 *   106827 COP), así que se aceptan;
 * - un decimal que no cabe en la unidad mínima (`106827.5` COP, `1.005` USD) se
 *   rechaza: redondearlo conciliaría un cobro por un importe que el cliente no
 *   pagó;
 * - un texto que no es un decimal (`1e5`, `50.000,00`, `-100`) también se
 *   rechaza.
 *
 * `absent` es solo el campo que no viene: un importe presente pero ilegible
 * nunca se trata como si faltara, porque eso saltaría la conciliación.
 */
export type GatewayAmount =
  | { readonly status: 'absent' }
  | { readonly status: 'valid'; readonly minor: bigint }
  | { readonly status: 'invalid'; readonly reason: string };

const AMOUNT_PATTERN = /^(\d+)(?:\.(\d+))?$/;

export function parseGatewayAmount(
  raw: string | null,
  currency: string | null,
): GatewayAmount {
  if (raw === null) return { status: 'absent' };

  const match = AMOUNT_PATTERN.exec(raw);
  if (!match) {
    return { status: 'invalid', reason: `«${raw}» no es un importe decimal` };
  }

  const whole = match[1];
  const fraction = match[2] ?? '';
  const exponent = currencyExponent(currency ?? 'COP');

  // Solo cuentan los decimales distintos de cero: `1.500` en COP es un importe
  // irrepresentable (1,5 pesos), pero `1.5000` no aporta nada al exponente 0.
  if (fraction.replace(/0+$/, '').length > exponent) {
    return {
      status: 'invalid',
      reason: `«${raw}» tiene más decimales de los que admite ${currency ?? 'COP'}`,
    };
  }

  const cents =
    exponent === 0 ? '0' : fraction.padEnd(exponent, '0').slice(0, exponent);

  return {
    status: 'valid',
    minor: BigInt(whole) * 10n ** BigInt(exponent) + BigInt(cents),
  };
}
