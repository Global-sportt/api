import type { Periodicity } from './plan-catalog';
import { subscriptionSettings } from './subscription-settings';

export const GRACE_DAYS = subscriptionSettings().graceDays;
export const DEFAULT_RETRIES = GRACE_DAYS - 1;

/** Días de 24 horas desde el fin exclusivo del ciclo pagado. */
export function renewalGraceEndsAt(end: Date): Date {
  return new Date(end.getTime() + subscriptionSettings().graceMs);
}

/**
 * Aritmética del ciclo de cobro, pura y en UTC.
 *
 * `addPeriod` conserva el día del mes y lo recorta al último día del mes
 * destino (31 de enero + 1 mes = 28/29 de febrero). Sin ese recorte, un alta
 * hecha el día 31 saltaría al mes siguiente y el cobro se desfasaría.
 *
 * `quoteRemainingCycle` calcula lo que cuesta promover el plan por lo que
 * queda del ciclo: el valor prorrateado del plan objetivo menos el valor no
 * consumido del plan actual. Se redondea a la baja para no cobrar de más y
 * nunca es negativo (un cambio a un plan más barato no genera saldo a favor).
 */

const DAY_MS = 24 * 60 * 60 * 1000;

const MONTHS_BY_PERIODICITY: Record<Periodicity, number> = {
  monthly: 1,
  quarterly: 3,
  yearly: 12,
};

function daysInMonth(year: number, monthIndex: number): number {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

/** Fin exclusivo de un período que empieza en `start`. */
export function addPeriod(start: Date, periodicity: Periodicity): Date {
  const months = MONTHS_BY_PERIODICITY[periodicity];
  const year = start.getUTCFullYear();
  const month = start.getUTCMonth() + months;
  const day = start.getUTCDate();

  const targetYear = year + Math.floor(month / 12);
  const targetMonth = ((month % 12) + 12) % 12;
  const targetDay = Math.min(day, daysInMonth(targetYear, targetMonth));

  return new Date(
    Date.UTC(
      targetYear,
      targetMonth,
      targetDay,
      start.getUTCHours(),
      start.getUTCMinutes(),
      start.getUTCSeconds(),
      start.getUTCMilliseconds(),
    ),
  );
}

export interface RemainingCycleQuote {
  /** Importe a cobrar por promover el plan en lo que resta del ciclo. */
  amountMinor: bigint;
  /** Días que quedan, redondeados hacia arriba. */
  remainingDays: number;
  /** Fracción del ciclo que resta, entre 0 y 1 (para mostrar en la UI). */
  remainingRatio: number;
}

export function quoteRemainingCycle(input: {
  currentPriceMinor: bigint;
  targetPriceMinor: bigint;
  periodStart: Date;
  periodEnd: Date;
  now: Date;
}): RemainingCycleQuote {
  const { currentPriceMinor, targetPriceMinor, periodStart, periodEnd, now } =
    input;

  if (currentPriceMinor < 0n || targetPriceMinor < 0n) {
    throw new RangeError('Los precios no pueden ser negativos');
  }

  const totalMs = periodEnd.getTime() - periodStart.getTime();
  if (totalMs <= 0) {
    throw new RangeError('El período debe terminar después de empezar');
  }

  const remainingMs = Math.min(
    Math.max(periodEnd.getTime() - now.getTime(), 0),
    totalMs,
  );
  const remainingRatio = remainingMs / totalMs;
  const remainingDays = Math.ceil(remainingMs / DAY_MS);

  const currentRemaining = (currentPriceMinor * BigInt(remainingMs)) / BigInt(totalMs);
  const targetRemaining = (targetPriceMinor * BigInt(remainingMs)) / BigInt(totalMs);
  const amountMinor =
    targetRemaining > currentRemaining ? targetRemaining - currentRemaining : 0n;

  return { amountMinor, remainingDays, remainingRatio };
}

/** ¿Toca cobrar ya el siguiente período? */
export function isDue(nextChargeAt: Date | null, now: Date): boolean {
  return nextChargeAt !== null && nextChargeAt.getTime() <= now.getTime();
}
