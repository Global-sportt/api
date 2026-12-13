import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { AppConfigService } from '../src/config/app-config.service';
import { PLAN_CATALOG } from '../src/modules/subscriptions/plan-catalog';
import { E2E_ORIGIN } from './e2e-fixtures';

jest.setTimeout(120_000);

const ORIGIN = E2E_ORIGIN;
const PATH = '/api/v1/public/plans';

/**
 * Aislamiento del catálogo público (m3af).
 *
 * Es la única superficie anónima del módulo de suscripciones: debe responder
 * sin token, con la oferta activa y sin datos internos ni de la sede. El
 * segundo bloque comprueba que no se abrió nada más: las rutas privadas del
 * mismo módulo siguen devolviendo 401 sin sesión.
 */
describe('GET /public/plans (e2e)', () => {
  let app: INestApplication;

  function server() {
    return app.getHttpServer();
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication();
    configureApp(app, app.get(AppConfigService), { swagger: false });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('responde sin sesión con la oferta activa y su forma pública', async () => {
    const response = await request(server())
      .get(PATH)
      .set('Origin', ORIGIN)
      .expect(200);

    expect(response.body.currency).toBe('COP');
    expect(response.body.periodicities).toEqual([
      'monthly',
      'quarterly',
      'yearly',
    ]);
    expect(Array.isArray(response.body.plans)).toBe(true);
    expect(Object.keys(response.body).sort()).toEqual([
      'currency',
      'periodicities',
      'plans',
    ]);

    const ids = response.body.plans.map((plan: { id: string }) => plan.id);
    expect(ids).toEqual(expect.arrayContaining(['free', 'basic', 'premium']));

    for (const plan of response.body.plans) {
      expect(Object.keys(plan).sort()).toEqual([
        'benefits',
        'id',
        'name',
        'prices',
      ]);
      const definition = PLAN_CATALOG.find((item) => item.id === plan.id);
      expect(definition).toBeDefined();
      if (!definition?.prices) {
        expect(plan.prices).toBeNull();
        continue;
      }
      expect(plan.prices).toEqual({
        monthly: definition.prices.monthly.toString(),
        quarterly: definition.prices.quarterly.toString(),
        yearly: definition.prices.yearly.toString(),
      });
    }

    const basic = response.body.plans.find(
      (plan: { id: string }) => plan.id === 'basic',
    );
    expect(basic.benefits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ capability: 'eventos.gestionar' }),
      ]),
    );
  });

  it('no filtra datos internos ni de la sede', async () => {
    const response = await request(server())
      .get(PATH)
      .set('Origin', ORIGIN)
      .expect(200);

    const body = JSON.stringify(response.body);
    for (const internal of [
      '"tier"',
      '"limits"',
      '"checkout"',
      '"establishmentId"',
      '"planId"',
      '"subscriptions"',
      '"consents"',
      '"autoCharge"',
      '"priceMinor"',
      '"maskedCard"',
    ]) {
      expect(body).not.toContain(internal);
    }
  });

  it('no abre las rutas privadas del módulo', async () => {
    await request(server())
      .get('/api/v1/subscriptions/plans')
      .set('Origin', ORIGIN)
      .expect(401);

    await request(server())
      .get('/api/v1/admin/plans')
      .set('Origin', ORIGIN)
      .expect(401);

    await request(server())
      .get('/api/v1/establishments/00000000-0000-4000-8000-000000000000/subscription')
      .set('Origin', ORIGIN)
      .expect(401);
  });
});
