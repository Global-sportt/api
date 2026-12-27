import {
  effectivePlanId,
  findPlan,
  isUpgrade,
  limitsFor,
  PERIODICITIES,
  PLAN_CATALOG,
  priceFor,
  requirePaidPlan,
  requirePlan,
} from '@/modules/subscriptions/plan-catalog';

describe('catálogo de planes', () => {
  it('expone free, basic y premium con el mismo identificador del CU de planes', () => {
    expect(PLAN_CATALOG.map((plan) => plan.id)).toEqual([
      'free',
      'basic',
      'premium',
    ]);
    expect(findPlan('free')).toBeDefined();
    expect(findPlan('inexistente')).toBeUndefined();
  });

  it('solo los planes de pago tienen precio en las tres periodicidades', () => {
    expect(findPlan('free')?.prices).toBeNull();
    for (const planId of ['basic', 'premium'] as const) {
      const prices = requirePaidPlan(planId).prices;
      expect(Object.keys(prices).sort()).toEqual([...PERIODICITIES].sort());
      for (const periodicity of PERIODICITIES) {
        expect(prices[periodicity]).toBeGreaterThan(0n);
      }
    }
  });

  it('los planes de pago respetan el descuento por periodicidad', () => {
    for (const planId of ['basic', 'premium'] as const) {
      const monthly = priceFor(planId, 'monthly');
      expect(priceFor(planId, 'quarterly')).toBeLessThan(monthly * 3n);
      expect(priceFor(planId, 'yearly')).toBeLessThan(monthly * 12n);
    }
  });

  it('rechaza cobrar el plan gratuito y los planes desconocidos', () => {
    expect(() => requirePaidPlan('free')).toThrow(/Gratuito/);
    expect(() => requirePlan('oro')).toThrow(/no existe/);
  });

  it('ordena los niveles para distinguir ascenso de descenso', () => {
    expect(isUpgrade('basic', 'premium')).toBe(true);
    expect(isUpgrade('premium', 'basic')).toBe(false);
    expect(isUpgrade('basic', 'basic')).toBe(false);
    expect(isUpgrade('free', 'basic')).toBe(true);
  });

  it('aplica límites Free mientras la suscripción no está activa', () => {
    const free = limitsFor('free');

    expect(effectivePlanId('active', 'premium')).toBe('premium');
    expect(effectivePlanId('pending_payment', 'premium')).toBe('free');
    expect(effectivePlanId('paused', 'premium')).toBe('free');
    expect(effectivePlanId('expired', 'premium')).toBe('free');
    expect(limitsFor(effectivePlanId('paused', 'premium'))).toEqual(free);
  });
});
