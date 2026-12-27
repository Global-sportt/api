import { AppError } from '@/common/errors/app-error';
import {
  inclusiveDays,
  parseLocalTime,
  shiftWindow,
} from '@/modules/shifts/shift-time';

describe('parseLocalTime', () => {
  it('convierte HH:MM a minutos, incluido 24:00 como fin', () => {
    expect(parseLocalTime('00:00', 'startTime')).toBe(0);
    expect(parseLocalTime('09:30', 'startTime')).toBe(570);
    expect(parseLocalTime('24:00', 'endTime')).toBe(1440);
  });

  it.each(['9:00', '24:30', '12:60', 'aa:bb', ''])(
    'rechaza %p con VALIDATION_ERROR',
    (value) => {
      expect(() => parseLocalTime(value, 'startTime')).toThrow(AppError);
    },
  );
});

describe('shiftWindow', () => {
  it('resuelve la hora local de la sede a UTC (Bogotá, UTC-5)', () => {
    const window = shiftWindow(
      '2026-12-20',
      '10:00',
      '14:00',
      'America/Bogota',
    );

    expect(window.startsAt.toISOString()).toBe('2026-12-20T15:00:00.000Z');
    expect(window.endsAt.toISOString()).toBe('2026-12-20T19:00:00.000Z');
  });

  it('permite un turno que termina a las 24:00', () => {
    const window = shiftWindow(
      '2026-12-20',
      '20:00',
      '24:00',
      'America/Bogota',
    );

    expect(window.endsAt.toISOString()).toBe('2026-12-21T05:00:00.000Z');
  });

  it('rechaza un fin anterior o igual al inicio', () => {
    expect(() =>
      shiftWindow('2026-12-20', '14:00', '14:00', 'America/Bogota'),
    ).toThrow(AppError);
    expect(() =>
      shiftWindow('2026-12-20', '14:00', '10:00', 'America/Bogota'),
    ).toThrow(AppError);
  });

  it('rechaza una fecha inválida', () => {
    expect(() =>
      shiftWindow('2026-02-30', '10:00', '12:00', 'America/Bogota'),
    ).toThrow(AppError);
  });
});

describe('inclusiveDays', () => {
  it('cuenta ambos extremos', () => {
    expect(inclusiveDays('2026-12-01', '2026-12-01')).toBe(1);
    expect(inclusiveDays('2026-12-01', '2026-12-03')).toBe(3);
    expect(inclusiveDays('2026-12-03', '2026-12-01')).toBe(-1);
  });
});
