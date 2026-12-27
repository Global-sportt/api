import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { GroupScope } from '@prisma/client';
import request from 'supertest';
import { PermissionResolver } from '@/common/authz/permission-resolver.service';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { AppConfigService } from '../src/config/app-config.service';
import {
  AUTHORIZATION_SERVICE,
  PLAN_KIND,
  type AuthorizationService,
  type QueryPlan,
} from '../src/common/authz/authorization.types';
import { PrismaService } from '../src/prisma/prisma.service';
import { E2E_ORIGIN, E2E_TEST_PASSWORD } from './e2e-fixtures';
import { buildE2eRegisterBody } from './e2e-register-body';
import { withE2eEstablishmentOnboarding } from './e2e-establishment-body';

jest.setTimeout(180_000);

const ORIGIN = E2E_ORIGIN;
const PASSWORD = E2E_TEST_PASSWORD;
const TIMEZONE = 'America/Bogota';

interface TestUser {
  userId: string;
  email: string;
  token: string;
}

/**
 * PDP double for the default run. With `E2E_REAL_CERBOS=1` the real Cerbos
 * process at 127.0.0.1:3592 evaluates the same policies.
 */
function scopedPdp(): AuthorizationService {
  return {
    async can(principal, resourceKind, action, resource): Promise<boolean> {
      const scope = principal.permissions[`${resourceKind}:${action}`];
      if (!scope) return false;
      if (scope === 'platform') return true;
      if (resourceKind === 'plan' && action === 'read') return scope === 'own';
      if (scope === 'establishment') {
        return (
          typeof principal.establishmentId === 'string' &&
          resource?.establishmentId === principal.establishmentId
        );
      }
      return false;
    },
    async plan(principal, resourceKind, action): Promise<QueryPlan> {
      const scope = principal.permissions[`${resourceKind}:${action}`];
      if (!scope) return { kind: PLAN_KIND.ALWAYS_DENIED };
      if (scope === 'platform') return { kind: PLAN_KIND.ALWAYS_ALLOWED };
      if (scope === 'establishment') {
        return {
          kind: PLAN_KIND.CONDITIONAL,
          condition: {
            expression: {
              operator: 'eq',
              operands: [
                { value: principal.establishmentId ?? null },
                { variable: 'request.resource.attr.establishmentId' },
              ],
            },
          },
        };
      }
      return { kind: PLAN_KIND.ALWAYS_DENIED };
    },
  };
}

let app: INestApplication;
let prisma: PrismaService;
let ipCounter = 700;

function server() {
  return app.getHttpServer();
}

function nextIp(): string {
  ipCounter += 1;
  return `10.70.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`;
}

function bearer(builder: request.Test, token: string): request.Test {
  return builder.set('Authorization', `Bearer ${token}`).set('Origin', ORIGIN);
}

async function registerUser(label: string): Promise<TestUser> {
  const ip = nextIp();
  const email = `e2e-plans-${label}-${Date.now()}-${ipCounter}@example.com`;

  const registered = await request(server())
    .post('/api/v1/auth/register')
    .set('Origin', ORIGIN)
    .set('X-Forwarded-For', ip)
    .send(buildE2eRegisterBody(email, PASSWORD, label))
    .expect(201);

  const verificationToken = registered.body?.dev?.verificationToken as
    | string
    | undefined;
  expect(typeof verificationToken).toBe('string');

  await request(server())
    .post('/api/v1/auth/verify-email')
    .set('Origin', ORIGIN)
    .set('X-Forwarded-For', ip)
    .send({ token: verificationToken })
    .expect(200);

  return login(email);
}

async function login(email: string): Promise<TestUser> {
  const response = await request(server())
    .post('/api/v1/auth/login')
    .set('Origin', ORIGIN)
    .set('X-Forwarded-For', nextIp())
    .send({ email, password: PASSWORD })
    .expect(200);

  return {
    userId: response.body.user.id as string,
    email,
    token: response.body.accessToken as string,
  };
}

async function assignPlatformAdmin(userId: string): Promise<void> {
  const group = await prisma.securityGroup.findFirst({
    where: { establishmentId: null, slug: 'platform-admin' },
    select: { id: true },
  });

  if (!group) {
    throw new Error('Falta el grupo global platform-admin; ejecuta el seed.');
  }

  await prisma.userGlobalGroup.create({
    data: { userId, groupId: group.id, groupScope: GroupScope.global },
  });
}

async function registerAdmin(): Promise<TestUser> {
  const admin = await registerUser('admin');
  await assignPlatformAdmin(admin.userId);
  return login(admin.email);
}

describe('Planes y capacidades (e2e)', () => {
  let admin: TestUser;
  let owner: TestUser;
  let outsider: TestUser;
  let establishmentId: string;
  let planName: string;

  beforeAll(async () => {
    const builder = Test.createTestingModule({ imports: [AppModule] });

    if (process.env.E2E_REAL_CERBOS !== '1') {
      builder.overrideProvider(AUTHORIZATION_SERVICE).useValue(scopedPdp());
    }

    const moduleRef = await builder.compile();
    app = moduleRef.createNestApplication();
    configureApp(app, app.get(AppConfigService), { swagger: false });
    await app.init();
    prisma = app.get(PrismaService);

    await prisma.booking.deleteMany();
    await prisma.establishment.deleteMany();
    await prisma.plan.deleteMany({ where: { id: { startsWith: 'e2e-' } } });
    await prisma.$executeRawUnsafe(
      'TRUNCATE TABLE "auth_events", "oauth_states", "refresh_tokens", "sessions", "verification_tokens", "oauth_accounts", "profiles", "users" RESTART IDENTITY CASCADE',
    );

    admin = await registerAdmin();
    owner = await registerUser('owner');
    outsider = await registerUser('outsider');
    planName = `E2E Competencias ${Date.now()}`;

    const created = await bearer(
      request(server())
        .post('/api/v1/admin/establishments')
        .send(
          withE2eEstablishmentOnboarding({
            name: 'E2E Planes',
            slug: `e2e-plans-${Date.now()}`,
            timezone: TIMEZONE,
            currency: 'COP',
            transferKey: 'llave-transferencia-planes-e2e',
            ownerUserId: owner.userId,
          }),
        ),
      admin.token,
    ).expect(201);

    establishmentId = created.body.id as string;
  });

  afterAll(async () => {
    await prisma.plan.deleteMany({ where: { id: { startsWith: 'e2e-' } } });
    await app.close();
  });

  it('rechaza el listado y el detalle con sesión válida pero sin plan:read', async () => {
    const user = await registerUser('sinlectura');
    await prisma.userGlobalGroup.deleteMany({ where: { userId: user.userId } });
    app.get(PermissionResolver).invalidate();
    for (const path of ['/api/v1/subscriptions/plans', '/api/v1/subscriptions/plans/basic']) {
      const denied = await bearer(request(server()).get(path), user.token).expect(403);
      expect(denied.body.code).toBe('PERMISSION_DENIED');
    }
  });

  it('permite consultar planes sin sede y reserva su administración al Maestro', async () => {
    const url = '/api/v1/subscriptions/plans';
    await request(server()).get(url + '/basic').set('Origin', ORIGIN).expect(401);
    for (const user of [outsider, owner, admin]) {
      const catalog = await bearer(request(server()).get(url), user.token).expect(200);
      expect(catalog.body.plans).toContainEqual(expect.objectContaining({ id: 'basic' }));
      const detail = await bearer(request(server()).get(url + '/basic'), user.token).expect(200);
      expect(detail.body.id).toBe('basic');
    }
    await bearer(request(server()).get('/api/v1/admin/plans'), outsider.token).expect(403);
  });

  it('el Maestro crea un plan con nombre y beneficios', async () => {
    const response = await bearer(
      request(server())
        .post('/api/v1/admin/plans')
        .send({
          name: planName,
          benefits: [
            {
              capability: 'eventos.gestionar',
              label: 'Crear competencias, inscripciones y tablas',
            },
            { capability: 'noticias.crear', label: 'Publicar noticias' },
          ],
        }),
      admin.token,
    ).expect(201);

    expect(response.body).toEqual({
      id: expect.stringMatching(/^e2e-competencias-/),
      name: planName,
      benefits: [
        { capability: 'eventos.gestionar', label: 'Crear competencias, inscripciones y tablas' },
        { capability: 'noticias.crear', label: 'Publicar noticias' },
      ],
    });
  });

  it('rechaza el alta sin beneficios, con capacidad duplicada o desconocida', async () => {
    const base = { name: `E2E Invalido ${Date.now()}` };

    await bearer(
      request(server()).post('/api/v1/admin/plans').send({ ...base, benefits: [] }),
      admin.token,
    ).expect(400);

    await bearer(
      request(server())
        .post('/api/v1/admin/plans')
        .send({
          ...base,
          benefits: [
            { capability: 'eventos.gestionar', label: 'Uno' },
            { capability: 'eventos.gestionar', label: 'Dos' },
          ],
        }),
      admin.token,
    ).expect(400);

    await bearer(
      request(server())
        .post('/api/v1/admin/plans')
        .send({
          ...base,
          benefits: [{ capability: 'eventos.borrar', label: 'Borrar' }],
        }),
      admin.token,
    ).expect(400);
  });

  it('responde 409 cuando el plan ya existe', async () => {
    await bearer(
      request(server())
        .post('/api/v1/admin/plans')
        .send({
          name: planName,
          benefits: [{ capability: 'noticias.crear', label: 'Noticias' }],
        }),
      admin.token,
    ).expect(409);
  });

  it('reserva el alta al Maestro', async () => {
    await bearer(
      request(server())
        .post('/api/v1/admin/plans')
        .send({
          name: `E2E Owner ${Date.now()}`,
          benefits: [{ capability: 'noticias.crear', label: 'Noticias' }],
        }),
      owner.token,
    ).expect(403);

    await request(server())
      .post('/api/v1/admin/plans')
      .set('Origin', ORIGIN)
      .send({
        name: `E2E Anonimo ${Date.now()}`,
        benefits: [{ capability: 'noticias.crear', label: 'Noticias' }],
      })
      .expect(401);
  });

  it('lista los planes del catálogo y el plan creado', async () => {
    const response = await bearer(
      request(server()).get('/api/v1/admin/plans'),
      admin.token,
    ).expect(200);

    const ids = (response.body as { id: string }[]).map((plan) => plan.id);

    expect(ids).toEqual(expect.arrayContaining(['free', 'basic', 'premium']));
    expect(ids.some((id) => /^e2e-competencias-/.test(id))).toBe(true);
  });

  it('carga el detalle de un plan con sus beneficios', async () => {
    const response = await bearer(
      request(server()).get('/api/v1/admin/plans/basic'),
      admin.token,
    ).expect(200);

    expect(response.body).toEqual({
      id: 'basic',
      name: expect.any(String),
      benefits: expect.arrayContaining([
        expect.objectContaining({ capability: 'eventos.gestionar' }),
      ]),
    });
  });

  it('distingue el plan capabilities del catálogo', async () => {
    const created = await bearer(
      request(server()).post('/api/v1/admin/plans').send({
        name: 'Capabilities',
        benefits: [{ capability: 'noticias.crear', label: 'Publicar noticias' }],
      }),
      admin.token,
    ).expect(201);
    try {
      const detail = await bearer(
        request(server()).get('/api/v1/admin/plans/by-id/capabilities'),
        admin.token,
      ).expect(200);
      expect(detail.body).toEqual(created.body);
    } finally {
      await prisma.plan.delete({ where: { id: created.body.id as string } });
    }
  });

  it('lista las capacidades que un plan puede encender', async () => {
    const response = await bearer(
      request(server()).get('/api/v1/admin/plans/capabilities'),
      admin.token,
    ).expect(200);

    expect(response.body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'eventos.gestionar' }),
      ]),
    );
  });

  it('reserva el detalle y las capacidades al Maestro', async () => {
    await bearer(
      request(server()).get('/api/v1/admin/plans/basic'),
      owner.token,
    ).expect(403);

    await bearer(
      request(server()).get('/api/v1/admin/plans/capabilities'),
      owner.token,
    ).expect(403);
  });

  it('publica las capacidades del plan activo en el contexto de la sede', async () => {
    const free = await bearer(
      request(server()).get(`/api/v1/establishments/${establishmentId}/capabilities`),
      owner.token,
    ).expect(200);

    expect(free.body).toEqual({
      establishmentId,
      plan: { id: 'free', name: 'Gratuito' },
      permissions: expect.objectContaining({
        'establishment:read': 'establishment',
      }),
      capabilities: [],
    });

    await prisma.establishment.update({
      where: { id: establishmentId },
      data: { planId: 'basic' },
    });

    const basic = await bearer(
      request(server()).get(`/api/v1/establishments/${establishmentId}/capabilities`),
      owner.token,
    ).expect(200);

    expect(basic.body).toEqual({
      establishmentId,
      plan: { id: 'basic', name: 'Básico' },
      permissions: expect.objectContaining({
        'establishment:read': 'establishment',
      }),
      capabilities: ['eventos.gestionar', 'noticias.crear'],
    });
    expect(basic.body.capabilities).not.toContain('establishment:read');
    expect(Object.keys(basic.body.permissions)).not.toContain(
      'eventos.gestionar',
    );
  });

  it('deja al Maestro leer las capacidades de una sede', async () => {
    const response = await bearer(
      request(server()).get(`/api/v1/establishments/${establishmentId}/capabilities`),
      admin.token,
    ).expect(200);

    expect(response.body.plan.id).toBe('basic');
    expect(response.body.permissions).toEqual(
      expect.objectContaining({ 'plan:manage': 'platform' }),
    );
  });

  it('rechaza a quien no tiene membresía activa en la sede', async () => {
    await bearer(
      request(server()).get(`/api/v1/establishments/${establishmentId}/capabilities`),
      outsider.token,
    ).expect(403);

    await bearer(
      request(server()).get(
        '/api/v1/establishments/0b8f6a2e-4c1d-4e2f-9a3b-5c6d7e8f9a0b/capabilities',
      ),
      owner.token,
    ).expect(404);
  });
});
