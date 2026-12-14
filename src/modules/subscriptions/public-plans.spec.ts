import type { AppLogger } from '@/common/logging/app-logger.service';
import type { AppConfigService } from '@/config/app-config.service';
import type { PaymentGateway } from '@/modules/card-payments/gateway/payment-gateway.types';
import type { PrismaService } from '@/prisma/prisma.service';
import { PLAN_CATALOG } from './plan-catalog';
import { SubscriptionsService } from './subscriptions.service';

function buildService(rows: unknown[]) {
  const plan = { findMany: jest.fn().mockResolvedValue(rows) };
  const prisma = { plan } as unknown as PrismaService;
  const service = new SubscriptionsService(
    prisma,
    { davipayConfig: null } as unknown as AppConfigService,
    { raw: { info: jest.fn(), warn: jest.fn() } } as unknown as AppLogger,
    { createCheckoutSession: jest.fn() } as unknown as PaymentGateway,
  );
  return { service, plan };
}

const BASIC = PLAN_CATALOG.find((plan) => plan.id === 'basic')!;

describe('SubscriptionsService — catálogo público', () => {
  it('publica la oferta activa con precios, periodicidades y prestaciones', async () => {
    const { service } = buildService([
      {
        id: 'premium',
        name: 'Premium',
        benefits: [
          { capabilityCode: 'eventos.gestionar', label: 'Eventos' },
          { capabilityCode: 'noticias.crear', label: 'Noticias' },
        ],
      },
      { id: 'free', name: 'Gratuito', benefits: [] },
    ]);

    const catalog = await service.publicCatalog();

    expect(catalog.currency).toBe('COP');
    expect(catalog.periodicities).toEqual(['monthly', 'quarterly', 'yearly']);
    expect(catalog.plans.map((plan) => plan.id)).toEqual(['free', 'premium']);
    expect(catalog.plans[0]).toEqual({
      id: 'free',
      name: 'Gratuito',
      prices: null,
      benefits: [],
    });
    expect(catalog.plans[1].prices).toEqual({
      monthly: expect.stringMatching(/^\d+$/),
      quarterly: expect.stringMatching(/^\d+$/),
      yearly: expect.stringMatching(/^\d+$/),
    });
    expect(catalog.plans[1].benefits).toEqual([
      { capability: 'eventos.gestionar', label: 'Eventos' },
      { capability: 'noticias.crear', label: 'Noticias' },
    ]);
  });

  it('mantiene la forma pública de /subscriptions/plans sin datos internos', async () => {
    const { service } = buildService([
      { id: 'basic', name: 'Básico', benefits: [] },
    ]);

    const catalog = await service.publicCatalog();

    expect(Object.keys(catalog).sort()).toEqual([
      'currency',
      'periodicities',
      'plans',
    ]);
    expect(Object.keys(catalog.plans[0]).sort()).toEqual([
      'benefits',
      'id',
      'name',
      'prices',
    ]);
    // Precios idénticos a los del catálogo privado, sin `tier` ni `limits`.
    expect(catalog.plans[0].prices).toEqual({
      monthly: BASIC.prices!.monthly.toString(),
      quarterly: BASIC.prices!.quarterly.toString(),
      yearly: BASIC.prices!.yearly.toString(),
    });

    const serialized = JSON.stringify(catalog);
    for (const internal of [
      '"tier"',
      '"limits"',
      '"checkout"',
      '"establishmentId"',
      '"planId"',
      '"subscription"',
      '"consents"',
      '"autoCharge"',
    ]) {
      expect(serialized).not.toContain(internal);
    }
  });

  it('solo publica la oferta del catálogo comercial presente en la base', async () => {
    const { service } = buildService([
      { id: 'enterprise', name: 'Enterprise', benefits: [] },
    ]);

    const catalog = await service.publicCatalog();

    expect(catalog.plans).toEqual([]);
  });

  it('consulta solo planes y beneficios: nunca sedes, cobros ni consentimientos', async () => {
    const { service, plan } = buildService([]);

    await service.publicCatalog();

    expect(plan.findMany).toHaveBeenCalledWith({
      select: {
        id: true,
        name: true,
        benefits: {
          select: { capabilityCode: true, label: true },
          orderBy: { capabilityCode: 'asc' },
        },
      },
    });
  });
});
