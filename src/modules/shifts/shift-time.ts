import { AppError } from '@/common/errors/app-error';
import {
  isValidDateOnly,
  wallClockToUtc,
} from '@/common/time/zoned-time';

/** Hora local `HH:MM`; `24:00` solo es válido como fin de turno. */
export const SHIFT_TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$|^24:00$/;

/** Rango máximo de un listado de turnos, en días inclusivos. */
export const SHIFT_MAX_RANGE_DAYS = 92;

export interface ShiftWindow {
  startsAt: Date;
  endsAt: Date;
}

/**
 * Convierte una hora local `HH:MM` a minutos desde medianoche. El turno vive
 * en el calendario de la sede, igual que el cierre diario: nunca se interpreta
 * con la zona horaria del servidor ni con la del cliente.
 */
export function parseLocalTime(value: string, field: string): number {
  const match = /^(\d{2}):(\d{2})$/.exec(value ?? '');
  if (!match) throw invalidTime(field);

  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const total = hours * 60 + minutes;

  if (!SHIFT_TIME_PATTERN.test(value) || total > 1440) {
    throw invalidTime(field);
  }

  return total;
}

export function shiftWindow(
  date: string,
  startTime: string,
  endTime: string,
  timezone: string,
): ShiftWindow {
  if (!isValidDateOnly(date)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'date debe ser una fecha YYYY-MM-DD válida.',
      [{ field: 'date', constraints: ['isDateOnly'] }],
    );
  }

  const startMinutes = parseLocalTime(startTime, 'startTime');
  const endMinutes = parseLocalTime(endTime, 'endTime');

  if (startMinutes >= 1440) throw invalidTime('startTime');

  if (endMinutes <= startMinutes) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'endTime debe ser posterior a startTime; los turnos no cruzan medianoche.',
      [{ field: 'endTime', constraints: ['isAfterStart'] }],
    );
  }

  const start = wallClockToUtc(date, startMinutes, timezone);
  const end = wallClockToUtc(date, endMinutes, timezone);

  if (!start.exists || !end.exists) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'El intervalo cae en un cambio de hora inexistente en la sede.',
      [{ field: 'startTime', constraints: ['isValidWallClock'] }],
    );
  }

  return { startsAt: start.instant, endsAt: end.instant };
}

export function dateOnlyToUtc(value: string): Date {
  return new Date(`${value}T00:00:00.000Z`);
}

export function formatDateOnly(value: Date): string {
  return value.toISOString().slice(0, 10);
}

export function requireDateOnly(value: string, field: string): string {
  if (typeof value !== 'string' || !isValidDateOnly(value)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `${field} debe ser una fecha YYYY-MM-DD válida.`,
      [{ field, constraints: ['isDateOnly'] }],
    );
  }

  return value;
}

/** Días inclusivos entre dos fechas locales; negativo si el rango se invierte. */
export function inclusiveDays(from: string, to: string): number {
  const fromUtc = dateOnlyToUtc(from).getTime();
  const toUtc = dateOnlyToUtc(to).getTime();
  return Math.round((toUtc - fromUtc) / 86_400_000) + 1;
}

function invalidTime(field: string): AppError {
  return new AppError(
    400,
    'VALIDATION_ERROR',
    `${field} debe tener formato HH:MM (24:00 solo como fin).`,
    [{ field, constraints: ['isLocalTime'] }],
  );
}
