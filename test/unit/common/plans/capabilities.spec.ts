import {
  CAPABILITY_CATALOG,
  CAPABILITY_CODES,
  FREE_PLAN_ID,
  PLAN_SEED,
  isCapabilityCode,
} from '@/common/plans/capabilities';

describe('catálogo de capacidades', () => {
  it('tiene claves únicas con formato recurso.acción', () => {
    const codes = CAPABILITY_CATALOG.map((capability) => capability.code);

    expect(new Set(codes).size).toBe(codes.length);
    for (const code of codes) {
      expect(code).toMatch(/^[a-z]+\.[a-z]+$/);
      expect(isCapabilityCode(code)).toBe(true);
    }
  });

  it('expone las claves declarables con el mismo contenido que el catálogo', () => {
    expect(CAPABILITY_CODES).toEqual(
      CAPABILITY_CATALOG.map((capability) => capability.code),
    );
    expect(CAPABILITY_CODES).toContain('eventos.gestionar');
    expect(CAPABILITY_CODES).toContain('noticias.crear');
  });

  it('rechaza una clave fuera del catálogo', () => {
    expect(isCapabilityCode('eventos.borrar')).toBe(false);
    expect(isCapabilityCode('')).toBe(false);
  });
});

describe('planes iniciales', () => {
  it('definen la capa gratuita sin beneficios', () => {
    const free = PLAN_SEED.find((plan) => plan.id === FREE_PLAN_ID);

    expect(free).toBeDefined();
    expect(free?.benefits).toEqual([]);
  });

  it('encienden eventos.gestionar en básico y premium', () => {
    const basic = PLAN_SEED.find((plan) => plan.id === 'basic');
    const premium = PLAN_SEED.find((plan) => plan.id === 'premium');

    expect(basic?.benefits.map((benefit) => benefit.capability)).toContain(
      'eventos.gestionar',
    );
    expect(premium?.benefits.map((benefit) => benefit.capability)).toContain(
      'eventos.gestionar',
    );
  });

  it('solo usan capacidades del catálogo, sin duplicarlas dentro del plan', () => {
    for (const plan of PLAN_SEED) {
      const codes = plan.benefits.map((benefit) => benefit.capability);

      expect(codes.filter((code) => !isCapabilityCode(code))).toEqual([]);
      expect(new Set(codes).size).toBe(codes.length);
      for (const benefit of plan.benefits) {
        expect(benefit.label.trim().length).toBeGreaterThanOrEqual(3);
      }
    }
  });
});
