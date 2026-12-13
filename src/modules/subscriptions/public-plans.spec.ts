import type { AppLogger } from '@/common/logging/app-logger.service';
import type { AppConfigService } from '@/config/app-config.service';
import type { PaymentGateway } from '@/modules/card-payments/gateway/payment-gateway.types';
import type { PrismaService } from '@/prisma/prisma.service';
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

describe('SubscriptionsService — catálogo público', () => {
  it('publica los planes vendibles con precio mensual y beneficios', async () => {
    const { service } = buildService([
      {
        id: 'premium',
        name: 'Premium',
        benefits: [
          { capabilityCode: 'eventos.gestionar', label: 'Eventos' },
          { capabilityCode: 'noticias.crear', label: 'Noticias' },
        ],
      },
      {
        id: 'free',
        name: 'Gratuito',
        benefits: [],
      },
    ]);

    const catalog = await service.publicCatalog();

    expect(catalog.currency).toBe('COP');
    expect(catalog.plans.map((plan) => plan.id)).toEqual(['free', 'premium']);
    expect(catalog.plans[0]).toMatchObject({
      id: 'free',
      priceMinor: '0',
      periodicity: 'monthly',
      benefits: [],
    });
    expect(catalog.plans[1]).toMatchObject({
      id: 'premium',
      periodicity: 'monthly',
    });
    expect(catalog.plans[1].priceMinor).toMatch(/^\d+$/);
    expect(catalog.plans[1].benefits).toEqual([
      { capability: 'eventos.gestionar', label: 'Eventos' },
      { capability: 'noticias.crear', label: 'Noticias' },
    ]);
  });

  it('no inventa cobro: checkout no soportado y consentimientos apagados', async () => {
    const { service } = buildService([]);

    const catalog = await service.publicCatalog();

    expect(catalog.plans).toEqual([]);
    expect(catalog.checkout).toEqual({
      supported: false,
      consents: { savedCard: false, autoCharge: false },
    });
  });

  it('ignora un plan sin precio en el catálogo comercial', async () => {
    const { service } = buildService([
      { id: 'enterprise', name: 'Enterprise', benefits: [] },
    ]);

    const catalog = await service.publicCatalog();

    expect(catalog.plans).toEqual([]);
  });
});
