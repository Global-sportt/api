/**
 * Card total math for a single booking.
 *
 * The customer pays one charge and the venue must receive the booking value
 * intact, so the total is solved backwards: the gateway commission
 * (`rate × total + fixed`, plus IVA on that commission) has to fit inside the
 * total together with the booking value and the platform fee.
 *
 *     total = (booking × (1 + platformRate) + fixed × (1 + iva))
 *             / (1 - gatewayRate × (1 + iva))
 *
 * Rates come from configuration; nothing here is hardcoded. Amounts are in the
 * platform's smallest chargeable unit (whole pesos for COP, ISO currency minor units otherwise)
 * and the result is rounded half-up, the convention the ledger already uses for
 * money.
 */

export interface CardFeeRates {
  /** Platform fee over the booking value. Default 2,65 %. */
  platformFeeRate: number;
  /** Gateway commission over the charged total. Default 2,64 %. */
  gatewayFeeRate: number;
  /** Gateway fixed fee per transaction, in minor units. Default 690 COP. */
  gatewayFixedFeeMinor: bigint;
  /** IVA applied on the gateway commission. Default 19 %. */
  ivaRate: number;
}

export interface CardTotals {
  /** Booking value: what the establishment must receive. */
  bookingAmountMinor: bigint;
  /** Platform fee registered on top of the booking value. */
  platformFeeMinor: bigint;
  /** Gateway commission implied by the total, IVA included. */
  gatewayFeeEstimatedMinor: bigint;
  /** Total charged to the customer. */
  totalMinor: bigint;
}

export interface CardTotalsOptions {
  /**
   * Kept for callers that need to round the total to a coarser step. The
   * default is the currency's smallest unit: the platform already stores COP
   * in whole pesos, so no extra rounding is applied.
   */
  roundingStepMinor?: bigint;
}

/** Fixed-point scale used to turn the configured rates into exact integers. */
const SCALE = 1_000_000n;

function toScaledRate(rate: number, field: string): bigint {
  if (!Number.isFinite(rate) || rate < 0 || rate > 1) {
    throw new RangeError(`${field} debe estar entre 0 y 1`);
  }
  return BigInt(Math.round(rate * Number(SCALE)));
}

/** Half-up division for non-negative operands. */
function divRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  return (numerator + denominator / 2n) / denominator;
}

/**
 * Gateway amounts travel in major units (`106827.18`), while the platform
 * stores the smallest chargeable unit of each currency: whole pesos for COP
 * (no decimals in circulation) and ISO currency minor units for the rest. These helpers are the
 * only place that conversion lives.
 */
const ZERO_DECIMAL = new Set([
  'COP',
  'BIF',
  'CLP',
  'DJF',
  'GNF',
  'ISK',
  'JPY',
  'KMF',
  'KRW',
  'PYG',
  'RWF',
  'UGX',
  'UYI',
  'VND',
  'VUV',
  'XAF',
  'XOF',
  'XPF',
]);
const THREE_DECIMAL = new Set(['BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND']);
const FOUR_DECIMAL = new Set(['CLF', 'UYW']);
// ISO 4217 (SIX list-one.xml), with the platform's whole-peso COP override.
export function currencyExponent(currency: string | null | undefined = 'COP'): number {
  const code = (currency || 'COP').trim().toUpperCase() || 'COP';
  if (ZERO_DECIMAL.has(code)) return 0;
  if (THREE_DECIMAL.has(code)) return 3;
  if (FOUR_DECIMAL.has(code)) return 4;
  return 2;
}

export function toGatewayAmount(amountMinor: bigint, currency: string): number {
  return Number(amountMinor) / 10 ** currencyExponent(currency);
}

export function fromGatewayAmount(amount: number, currency: string): bigint {
  return BigInt(Math.round(amount * 10 ** currencyExponent(currency)));
}

/**
 * Solves the card total for a booking and returns the full breakdown.
 *
 * `gatewayFeeEstimatedMinor` is an estimate by construction: the real
 * commission is only known from the gateway's own settlement report, which is
 * why `booking_payments` stores both numbers.
 */
export function computeCardTotals(
  bookingAmountMinor: bigint,
  rates: CardFeeRates,
  options: CardTotalsOptions = {},
): CardTotals {
  if (bookingAmountMinor <= 0n) {
    throw new RangeError('bookingAmountMinor debe ser mayor que cero');
  }

  const platformRate = toScaledRate(rates.platformFeeRate, 'platformFeeRate');
  const gatewayRate = toScaledRate(rates.gatewayFeeRate, 'gatewayFeeRate');
  const ivaRate = toScaledRate(rates.ivaRate, 'ivaRate');
  const fixedFee = rates.gatewayFixedFeeMinor;

  if (fixedFee < 0n) {
    throw new RangeError('gatewayFixedFeeMinor no puede ser negativo');
  }

  const one = SCALE;
  const oneWithIva = one + ivaRate;

  // total = R·(B·(R+p) + F·(R+i)) / (R² − g·(R+i)), with R the scale. Working
  // with the scaled numerator and denominator keeps the whole solve in integer
  // arithmetic instead of floating point.
  const numerator = one * (bookingAmountMinor * (one + platformRate) + fixedFee * oneWithIva);
  const denominator = one * one - gatewayRate * oneWithIva;

  const solved = divRoundHalfUp(numerator, denominator);
  const step = options.roundingStepMinor ?? 1n;
  const totalMinor = step <= 1n ? solved : divRoundHalfUp(solved, step) * step;
  const platformFeeMinor = divRoundHalfUp(bookingAmountMinor * platformRate, one);

  // Commission = (total × gatewayRate + fixed) × (1 + iva), solved in one
  // multiplication so the intermediate rounding cannot drift a cent.
  const gatewayFeeEstimatedMinor = divRoundHalfUp(
    (totalMinor * gatewayRate + fixedFee * one) * oneWithIva,
    one * one,
  );

  return {
    bookingAmountMinor,
    platformFeeMinor,
    gatewayFeeEstimatedMinor,
    totalMinor,
  };
}
