import { AppError } from '@/common/errors/app-error';
import { limitsFor } from '@/modules/subscriptions/plan-catalog';
import {
  FREE_ACCOUNT_ESTABLISHMENT_LIMIT,
  assertFreeEstablishmentLimit,
  assertSpaceLimit,
} from '@/common/plans/plan-limits';

async function expectLimitError(
  run: () => void,
  resource: 'spaces' | 'establishments',
  max: number,
  current: number,
): Promise<void> {
  try {
    run();
    throw new Error('Se esperaba PLAN_LIMIT_REACHED');
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.getStatus()).toBe(409);
    expect(appError.code).toBe('PLAN_LIMIT_REACHED');
    expect(appError.details).toMatchObject({ limit: resource, max, current });
  }
}

describe('plan-limits', () => {
  it('permite crear canchas mientras no se alcance el límite del plan', () => {
    const free = limitsFor('free');
    expect(() => assertSpaceLimit('free', free.spaces - 1)).not.toThrow();
    expect(() => assertSpaceLimit('basic', limitsFor('basic').spaces - 1)).not.toThrow();
  });

  it('deniega crear canchas al alcanzar el límite Free', async () => {
    await expectLimitError(
      () => assertSpaceLimit('free', limitsFor('free').spaces),
      'spaces',
      limitsFor('free').spaces,
      limitsFor('free').spaces,
    );
  });

  it('usa los límites del plan contratado y cae a Free si el plan no existe', () => {
    expect(() =>
      assertSpaceLimit('basic', limitsFor('basic').spaces - 1),
    ).not.toThrow();
    expect(() => assertSpaceLimit('desconocido', 1)).toThrow(
      /plan Gratuito/,
    );
  });

  it('deniega una segunda sede gratuita para la misma cuenta', async () => {
    expect(() => assertFreeEstablishmentLimit(0)).not.toThrow();
    await expectLimitError(
      () => assertFreeEstablishmentLimit(FREE_ACCOUNT_ESTABLISHMENT_LIMIT),
      'establishments',
      FREE_ACCOUNT_ESTABLISHMENT_LIMIT,
      FREE_ACCOUNT_ESTABLISHMENT_LIMIT,
    );
  });
});
