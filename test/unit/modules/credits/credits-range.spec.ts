import { AppError } from '@/common/errors/app-error';
import {
  localDateOf,
  localTimeOf,
  resolveCreditsCreatedRange,
} from '@/modules/credits/credits-range';
import { TIMEZONE } from './mocks/credit-fixtures';



describe('resolveCreditsCreatedRange', () => {
  it('convierte días locales inclusivos a un rango semiabierto UTC', () => {
    const range = resolveCreditsCreatedRange(
      '2026-12-01',
      '2026-12-10',
      TIMEZONE,
    );

    expect(range.fromInstant).toEqual(new Date('2026-12-01T05:00:00.000Z'));
    expect(range.toInstant).toEqual(new Date('2026-12-11T05:00:00.000Z'));
    expect(range.timezone).toBe(TIMEZONE);
  });

  it('admite ausencia de filtros', () => {
    const range = resolveCreditsCreatedRange(undefined, undefined, TIMEZONE);

    expect(range.fromInstant).toBeUndefined();
    expect(range.toInstant).toBeUndefined();
  });

  it('acepta exactamente 366 días inclusivos', () => {
    expect(() =>
      resolveCreditsCreatedRange('2025-01-01', '2026-01-01', TIMEZONE),
    ).not.toThrow();
  });

  it('rechaza un rango invertido', async () => {
    await expect(
      Promise.resolve().then(() =>
        resolveCreditsCreatedRange('2026-12-10', '2026-12-01', TIMEZONE),
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('rechaza más de 366 días', async () => {
    await expect(
      Promise.resolve().then(() =>
        resolveCreditsCreatedRange('2025-01-01', '2026-01-02', TIMEZONE),
      ),
    ).rejects.toBeInstanceOf(AppError);
  });

  it('rechaza fechas con formato inválido', async () => {
    await expect(
      Promise.resolve().then(() =>
        resolveCreditsCreatedRange('2026-13-01', undefined, TIMEZONE),
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('formatea fecha y hora locales de la sede', () => {
    const instant = new Date('2026-12-11T02:30:00.000Z');

    expect(localDateOf(instant, TIMEZONE)).toBe('2026-12-10');
    expect(localTimeOf(instant, TIMEZONE)).toBe('21:30');
  });
});
