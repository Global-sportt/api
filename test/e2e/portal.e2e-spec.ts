import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  GroupScope,
  MembershipStatus,
  UserStatus,
  VerificationTokenType,
} from '@prisma/client';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { configureApp } from '@/app.setup';
import { AppConfigService } from '@/config/app-config.service';
import {
  AUTHORIZATION_SERVICE,
  PLAN_KIND,
  type AuthorizationService,
} from '@/common/authz/authorization.types';
import { AppError } from '@/common/errors/app-error';
import { EstablishmentsService } from '@/modules/establishments/establishments.service';
import { PrismaService } from '@/prisma/prisma.service';
import { buildE2eRegisterBody } from './support/e2e-register-body';

jest.setTimeout(90_000);

const ORIGIN = 'http://localhost:5173';
const PASSWORD = 'frase-segura-2026';
const TRANSFER_KEY = 'llave-portal-e2e-2026';

/**
 * Only the external Cerbos PDP is replaced. Controllers, guards, Prisma, the
 * password policy and the email verification flow are the real ones, so the
 * onboarding transaction and the tenant permissions are exercised against
 * PostgreSQL.
 */
const fakePdp: AuthorizationService = {
  async can(principal, resourceKind, action): Promise<boolean> {
    return principal.permissions[`${resourceKind}:${action}`] !== undefined;
  },
  async plan() {
    return { kind: PLAN_KIND.ALWAYS_DENIED };
  },
};

interface RegisteredUser {
  userId: string;
  email: string;
  token: string;
  nationalId: string;
}

interface OnboardingBody {
  user: {
    id: string;
    email: string;
    status: string;
    displayName: string;
    nationalId: string;
    emailVerified: boolean;
  };
  establishment: {
    id: string;
    name: string;
    slug: string;
    status: string;
    transferKey: string;
    timezone: string;
    currency: string;
    contactEmail: string;
  };
  defaultSpace: { id: string; slug: string; sport: string };
  owner: {
    membershipId: string;
    userId: string;
    status: string;
    groups: string[];
  };
  verification: { required: boolean };
  dev?: { verificationToken: string };
}

let app: INestApplication;
let prisma: PrismaService;
let ipCounter = 600;

function server() {
  return app.getHttpServer();
}

function nextIp(): string {
  ipCounter += 1;
  return `10.77.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`;
}

function uniqueSlug(label: string): string {
  return `e2e-portal-${label}-${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 7)}`;
}

async function registerUser(label: string): Promise<RegisteredUser> {
  const ip = nextIp();
  const email = `e2e-portal-${label}-${Date.now()}-${ipCounter}@example.com`;
  const body = buildE2eRegisterBody(email, PASSWORD, label);

  const registered = await request(server())
    .post('/api/v1/auth/register')
    .set('Origin', ORIGIN)
    .set('X-Forwarded-For', ip)
    .send(body)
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

  const login = await request(server())
    .post('/api/v1/auth/login')
    .set('Origin', ORIGIN)
    .set('X-Forwarded-For', nextIp())
    .send({ email, password: PASSWORD })
    .expect(200);

  return {
    userId: login.body.user.id as string,
    email,
    token: login.body.accessToken as string,
    nationalId: body.nationalId as string,
  };
}

async function assignPlatformAdmin(userId: string): Promise<void> {
  const group = await prisma.securityGroup.findFirstOrThrow({
    where: { establishmentId: null, slug: 'platform-admin' },
    select: { id: true },
  });

  await prisma.userGlobalGroup.create({
    data: { userId, groupId: group.id, groupScope: GroupScope.global },
  });
}

function bearer(builder: request.Test, token: string): request.Test {
  return builder.set('Authorization', `Bearer ${token}`).set('Origin', ORIGIN);
}

function onboardingBody(
  overrides: {
    email?: string;
    nationalId?: string;
    slug?: string;
    transferKey?: string;
    password?: string;
  } = {},
): Record<string, unknown> {
  return {
    user: {
      email: overrides.email ?? `dueno-${Date.now()}-${ipCounter}@example.com`,
      nationalId: overrides.nationalId ?? '1099887766',
      displayName: 'Camila Ríos',
      password: overrides.password ?? 'una-frase-bien-larga-2026',
    },
    establishment: {
      name: 'Cancha Portal',
      slug: overrides.slug ?? uniqueSlug('onboarding'),
      transferKey: overrides.transferKey ?? TRANSFER_KEY,
    },
  };
}

function postOnboarding(body: Record<string, unknown>): request.Test {
  return request(server())
    .post('/api/v1/portal/owner-onboarding')
    .set('Origin', ORIGIN)
    .set('X-Forwarded-For', nextIp())
    .send(body);
}

function postEstablishment(
  token: string,
  body: Record<string, unknown>,
  idempotencyKey?: string,
): request.Test {
  const builder = bearer(
    request(server()).post('/api/v1/portal/establishments').send(body),
    token,
  );

  return idempotencyKey ? builder.set('Idempotency-Key', idempotencyKey) : builder;
}

/** Simula un dueño con plan pago para que pueda acumular varias sedes. */
async function markPaid(userId: string): Promise<void> {
  await prisma.establishment.updateMany({
    where: {
      memberships: {
        some: {
          userId,
          status: MembershipStatus.active,
          groups: { some: { group: { slug: 'owner' } } },
        },
      },
    },
    data: { planId: 'premium' },
  });
}

function putTransferKey(
  establishmentId: string,
  token: string,
  transferKey: string,
): request.Test {
  return bearer(
    request(server())
      .put(`/api/v1/establishments/${establishmentId}/transfer-key`)
      .send({ transferKey }),
    token,
  );
}

describe('Portal onboarding (e2e)', () => {
  beforeAll(async () => {
    const builder = Test.createTestingModule({ imports: [AppModule] });

    if (process.env.E2E_REAL_CERBOS !== '1') {
      builder.overrideProvider(AUTHORIZATION_SERVICE).useValue(fakePdp);
    }

    const moduleRef = await builder.compile();
    app = moduleRef.createNestApplication();
    configureApp(app, app.get(AppConfigService), { swagger: false });
    await app.init();
    prisma = app.get(PrismaService);

    await prisma.establishment.deleteMany();
    await prisma.$executeRawUnsafe(
      'TRUNCATE TABLE "auth_events", "oauth_states", "refresh_tokens", "sessions", "verification_tokens", "oauth_accounts", "profiles", "users" RESTART IDENTITY CASCADE',
    );
  });

  afterAll(async () => {
    await app.close();
  });

  describe('OpenAPI', () => {
    it('documenta ambos endpoints del portal con sus DTO', () => {
      const { SwaggerModule, DocumentBuilder } = jest.requireActual<typeof import('@nestjs/swagger')>(
        '@nestjs/swagger',
      );
      const document = SwaggerModule.createDocument(
        app,
        new DocumentBuilder().setTitle('test').setVersion('1.0.0').build(),
      );

      const onboarding = document.paths['/api/v1/portal/owner-onboarding'];
      expect(onboarding?.post?.requestBody).toMatchObject({
        required: true,
      });
      expect(Object.keys(onboarding?.post?.responses ?? {})).toEqual(
        expect.arrayContaining(['201', '400', '409']),
      );

      const establishments = document.paths['/api/v1/portal/establishments'];
      expect(establishments?.post?.requestBody).toMatchObject({ required: true });
      expect(Object.keys(establishments?.post?.responses ?? {})).toEqual(
        expect.arrayContaining(['201', '400', '401', '409']),
      );

      // El contrato de sede nunca expone ownerUserId: el owner es el actor.
      const schemas = document.components?.schemas ?? {};
      const portalEstablishment = schemas.PortalEstablishmentDto as
        | { properties?: Record<string, unknown> }
        | undefined;
      expect(portalEstablishment?.properties).toBeDefined();
      expect(Object.keys(portalEstablishment?.properties ?? {})).toEqual(
        expect.arrayContaining(['name', 'slug', 'timezone', 'currency', 'transferKey']),
      );
      expect(portalEstablishment?.properties?.ownerUserId).toBeUndefined();
    });
  });

  describe('POST /portal/owner-onboarding', () => {
    it('crea cuenta activa con grupo global player, sede y membresía owner', async () => {
      const body = onboardingBody({ nationalId: '1099000001' });
      const userEmail = (body.user as { email: string }).email;
      const slug = (body.establishment as { slug: string }).slug;

      const response = await postOnboarding(body).expect(201);
      const created = response.body as OnboardingBody;

      expect(created.user).toMatchObject({
        email: userEmail,
        status: UserStatus.active,
        displayName: 'Camila Ríos',
        nationalId: '1099000001',
        emailVerified: false,
      });
      expect(created.establishment).toMatchObject({
        slug,
        status: 'active',
        transferKey: TRANSFER_KEY,
        timezone: 'America/Bogota',
        currency: 'COP',
        contactEmail: userEmail,
      });
      expect(created.defaultSpace).toMatchObject({ slug: 'principal', sport: 'futbol' });
      expect(created.owner).toMatchObject({
        userId: created.user.id,
        status: MembershipStatus.active,
        groups: ['owner'],
      });
      expect(created.verification).toEqual({ required: true });
      expect(typeof created.dev?.verificationToken).toBe('string');

      // Mismos grupos globales que /auth/register: player, y nada más.
      const globalGroups = await prisma.userGlobalGroup.findMany({
        where: { userId: created.user.id },
        select: { group: { select: { slug: true } }, groupScope: true },
      });
      expect(globalGroups).toEqual([
        { group: { slug: 'player' }, groupScope: GroupScope.global },
      ]);

      // La membresía owner vive en la sede nueva y solo allí.
      const memberships = await prisma.membership.findMany({
        where: { userId: created.user.id },
        select: {
          establishmentId: true,
          status: true,
          groups: { select: { group: { select: { slug: true } } } },
        },
      });
      expect(memberships).toHaveLength(1);
      expect(memberships[0]).toMatchObject({
        establishmentId: created.establishment.id,
        status: MembershipStatus.active,
      });
      expect(memberships[0].groups.map((entry) => entry.group.slug)).toEqual([
        'owner',
      ]);

      const profile = await prisma.profile.findUniqueOrThrow({
        where: { userId: created.user.id },
        select: { displayName: true, nationalId: true },
      });
      expect(profile).toEqual({ displayName: 'Camila Ríos', nationalId: '1099000001' });
    });

    it('el correo debe verificarse antes de iniciar sesión y luego el dueño entra', async () => {
      const body = onboardingBody({ nationalId: '1099000002' });
      const email = (body.user as { email: string }).email;
      const password = (body.user as { password: string }).password;

      const created = (await postOnboarding(body).expect(201))
        .body as OnboardingBody;

      await request(server())
        .post('/api/v1/auth/login')
        .set('Origin', ORIGIN)
        .set('X-Forwarded-For', nextIp())
        .send({ email, password })
        .expect(403);

      await request(server())
        .post('/api/v1/auth/verify-email')
        .set('Origin', ORIGIN)
        .set('X-Forwarded-For', nextIp())
        .send({ token: created.dev?.verificationToken })
        .expect(200);

      const login = await request(server())
        .post('/api/v1/auth/login')
        .set('Origin', ORIGIN)
        .set('X-Forwarded-For', nextIp())
        .send({ email, password })
        .expect(200);

      expect(login.body.user).toMatchObject({
        id: created.user.id,
        email,
      });

      const pending = await prisma.verificationToken.count({
        where: { userId: created.user.id, type: VerificationTokenType.verify_email },
      });
      expect(pending).toBeGreaterThanOrEqual(1);
    });

    it('rechaza correo o cédula ya registrados con un mensaje genérico', async () => {
      const first = onboardingBody({ nationalId: '1099000003' });
      const created = (await postOnboarding(first).expect(201))
        .body as OnboardingBody;

      const sameEmail = await postOnboarding(
        onboardingBody({
          email: created.user.email,
          nationalId: '1099000004',
        }),
      ).expect(409);
      expect(sameEmail.body.code).toBe('ACCOUNT_ALREADY_EXISTS');

      const sameNationalId = await postOnboarding(
        onboardingBody({ nationalId: '1099000003' }),
      ).expect(409);
      expect(sameNationalId.body.code).toBe('ACCOUNT_ALREADY_EXISTS');
    });

    it('rechaza un slug ya usado y no crea la cuenta', async () => {
      const body = onboardingBody({ nationalId: '1099000005' });
      const slug = (body.establishment as { slug: string }).slug;

      await postOnboarding(body).expect(201);

      const conflicting = onboardingBody({ nationalId: '1099000006', slug });
      const conflictEmail = (conflicting.user as { email: string }).email;

      const response = await postOnboarding(conflicting).expect(409);
      expect(response.body.code).toBe('ESTABLISHMENT_SLUG_TAKEN');

      await expect(
        prisma.user.findUnique({ where: { email: conflictEmail }, select: { id: true } }),
      ).resolves.toBeNull();
    });

    it('valida cédula, contraseña débil y llave de transferencias obligatoria', async () => {
      const badId = await postOnboarding(
        onboardingBody({ nationalId: '12' }),
      ).expect(400);
      expect(badId.body.code).toBe('VALIDATION_ERROR');

      const weak = await postOnboarding(
        onboardingBody({ nationalId: '1099000007', password: 'password1234' }),
      ).expect(422);
      expect(weak.body.code).toEqual(expect.any(String));

      const noKey = onboardingBody({ nationalId: '1099000008' });
      delete (noKey.establishment as Record<string, unknown>).transferKey;
      const missing = await postOnboarding(noKey).expect(400);
      expect(missing.body.code).toBe('VALIDATION_ERROR');
    });

    it('rechaza ownerUserId en el body (whitelist estricta)', async () => {
      const body = onboardingBody({ nationalId: '1099000009' });
      (body as Record<string, unknown>).ownerUserId =
        '11111111-1111-4111-8111-111111111111';

      const response = await postOnboarding(body).expect(400);
      expect(response.body.code).toBe('VALIDATION_ERROR');
    });

    it('rechaza user o establishment nulos con 400 y sin crear cuenta', async () => {
      const usersBefore = await prisma.user.count();

      const nullEstablishment = onboardingBody({ nationalId: '1099000010' });
      const email = (nullEstablishment.user as { email: string }).email;
      (nullEstablishment as Record<string, unknown>).establishment = null;

      const noEstablishment = await postOnboarding(nullEstablishment).expect(400);
      expect(noEstablishment.body.code).toBe('VALIDATION_ERROR');
      await expect(
        prisma.user.findUnique({ where: { email }, select: { id: true } }),
      ).resolves.toBeNull();

      const nullUser = onboardingBody({ nationalId: '1099000011' });
      (nullUser as Record<string, unknown>).user = null;

      const noUser = await postOnboarding(nullUser).expect(400);
      expect(noUser.body.code).toBe('VALIDATION_ERROR');
      expect(await prisma.user.count()).toBe(usersBefore);
    });
  });

  describe('POST /portal/establishments', () => {
    let player: RegisteredUser;
    let multiOwner: OnboardingBody;
    let ownerUser: RegisteredUser;

    beforeAll(async () => {
      player = await registerUser('portal-player');

      const body = onboardingBody({ nationalId: '1099000100' });
      multiOwner = (await postOnboarding(body).expect(201)).body as OnboardingBody;
      ownerUser = {
        userId: multiOwner.user.id,
        email: multiOwner.user.email,
        token: '',
        nationalId: multiOwner.user.nationalId,
      };

      // El dueño recién creado debe verificar el correo antes de entrar.
      await request(server())
        .post('/api/v1/auth/verify-email')
        .set('Origin', ORIGIN)
        .set('X-Forwarded-For', nextIp())
        .send({ token: multiOwner.dev?.verificationToken })
        .expect(200);

      const login = await request(server())
        .post('/api/v1/auth/login')
        .set('Origin', ORIGIN)
        .set('X-Forwarded-For', nextIp())
        .send({
          email: multiOwner.user.email,
          password: 'una-frase-bien-larga-2026',
        })
        .expect(200);
      ownerUser.token = login.body.accessToken as string;
    });

    function venueBody(overrides: Record<string, unknown> = {}) {
      return {
        name: 'Cancha Portal Nueva',
        slug: uniqueSlug('sede'),
        transferKey: TRANSFER_KEY,
        ...overrides,
      };
    }

    it('un player autenticado crea su sede y queda como owner solo de ella', async () => {
      const body = venueBody();
      const response = await postEstablishment(player.token, body).expect(201);

      expect(response.body).toMatchObject({
        slug: body.slug,
        status: 'active',
        transferKey: TRANSFER_KEY,
        timezone: 'America/Bogota',
        currency: 'COP',
      });
      expect(response.body.owner).toMatchObject({
        userId: player.userId,
        status: MembershipStatus.active,
        groups: ['owner'],
      });
      expect(response.body.defaultSpace).toMatchObject({ slug: 'principal' });

      const memberships = await prisma.membership.findMany({
        where: { userId: player.userId },
        select: { establishmentId: true },
      });
      expect(memberships).toEqual([
        { establishmentId: response.body.id as string },
      ]);
      await markPaid(player.userId);
    });

    it('un dueño multisede agrega una segunda sede sin tocar la primera', async () => {
      const first = await prisma.membership.findFirstOrThrow({
        where: { userId: ownerUser.userId },
        select: { establishmentId: true, groups: { select: { group: { select: { slug: true } } } } },
      });

      await markPaid(ownerUser.userId);
      const second = await postEstablishment(
        ownerUser.token,
        venueBody({ name: 'Cancha Portal Sur' }),
      ).expect(201);
      await markPaid(ownerUser.userId);

      const self = await bearer(
        request(server()).get('/api/v1/me/establishments'),
        ownerUser.token,
      ).expect(200);

      const sedes = (self.body as Array<{ id: string; groups: string[] }>).filter(
        (entry) =>
          entry.id === first.establishmentId || entry.id === second.body.id,
      );
      expect(sedes).toHaveLength(2);
      for (const sede of sedes) {
        expect(sede.groups).toContain('owner');
      }

      // La membresía de la primera sede no se movió ni duplicó.
      const firstAfter = await prisma.membership.findFirstOrThrow({
        where: { userId: ownerUser.userId, establishmentId: first.establishmentId },
        select: { groups: { select: { group: { select: { slug: true } } } } },
      });
      expect(firstAfter.groups.map((entry) => entry.group.slug)).toEqual(['owner']);
    });

    it('un staff de otra sede también puede crear su propia sede', async () => {
      const staff = await registerUser('portal-staff');
      const ownerEst = multiOwner.establishment.id;

      await bearer(
        request(server())
          .post(`/api/v1/establishments/${ownerEst}/memberships`)
          .send({ userId: staff.userId, groupSlug: 'staff' }),
        ownerUser.token,
      ).expect(201);

      const created = await postEstablishment(
        staff.token,
        venueBody({ name: 'Cancha Staff' }),
      ).expect(201);

      const memberships = await prisma.membership.findMany({
        where: { userId: staff.userId },
        select: { establishmentId: true, groups: { select: { group: { select: { slug: true } } } } },
        orderBy: { establishmentId: 'asc' },
      });

      const own = memberships.find(
        (entry) => entry.establishmentId === created.body.id,
      );
      expect(own?.groups.map((entry) => entry.group.slug)).toEqual(['owner']);
      const staffMembership = memberships.find(
        (entry) => entry.establishmentId === ownerEst,
      );
      expect(staffMembership?.groups.map((entry) => entry.group.slug)).toEqual([
        'staff',
      ]);
    });

    it('ignora/rechaza ownerUserId externo y no crea la sede', async () => {
      const slug = uniqueSlug('hijack');
      const response = await postEstablishment(player.token, {
        name: 'Cancha Ajena',
        slug,
        transferKey: TRANSFER_KEY,
        ownerUserId: multiOwner.user.id,
      }).expect(400);

      expect(response.body.code).toBe('VALIDATION_ERROR');
      await expect(
        prisma.establishment.findUnique({ where: { slug }, select: { id: true } }),
      ).resolves.toBeNull();
    });

    it('exige autenticación y una llave de transferencias válida', async () => {
      await request(server())
        .post('/api/v1/portal/establishments')
        .set('Origin', ORIGIN)
        .send(venueBody())
        .expect(401);

      const noKey = await postEstablishment(player.token, {
        name: 'Cancha Sin Llave',
        slug: uniqueSlug('sin-llave'),
      }).expect(400);
      expect(noKey.body.code).toBe('VALIDATION_ERROR');
    });

    it('rechaza el slug ya ocupado por otra sede', async () => {
      const body = venueBody();
      await postEstablishment(player.token, body).expect(201);
      await markPaid(player.userId);

      const duplicate = await postEstablishment(
        ownerUser.token,
        venueBody({ slug: body.slug }),
      ).expect(409);
      expect(duplicate.body.code).toBe('ESTABLISHMENT_SLUG_TAKEN');
    });

    it('con Idempotency-Key devuelve el alta original y protege la clave', async () => {
      const body = venueBody();
      const key = `portal-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

      const first = await postEstablishment(player.token, body, key).expect(201);
      const replay = await postEstablishment(player.token, body, key).expect(201);
      expect(replay.body.id).toBe(first.body.id);

      await expect(
        prisma.establishment.count({ where: { slug: body.slug } }),
      ).resolves.toBe(1);

      const reused = await postEstablishment(
        player.token,
        venueBody({ slug: uniqueSlug('otra') }),
        key,
      ).expect(409);
      expect(reused.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
      await markPaid(player.userId);
    });

    it('solo el dueño de la sede o el Maestro actualizan la llave', async () => {
      const created = await postEstablishment(
        player.token,
        venueBody({ slug: uniqueSlug('llave') }),
      ).expect(201);
      await markPaid(player.userId);
      const establishmentId = created.body.id as string;

      const staff = await registerUser('portal-llave-staff');
      await bearer(
        request(server())
          .post(`/api/v1/establishments/${establishmentId}/memberships`)
          .send({ userId: staff.userId, groupSlug: 'staff' }),
        player.token,
      ).expect(201);

      // El dueño rota su propia llave.
      const rotated = await putTransferKey(
        establishmentId,
        player.token,
        'llave-rotada-2026',
      ).expect(200);
      expect(rotated.body.transferKey).toBe('llave-rotada-2026');

      // El staff de la sede no puede.
      await putTransferKey(establishmentId, staff.token, 'llave-staff').expect(403);

      // El dueño de otra sede tampoco (no es miembro).
      const foreign = await putTransferKey(
        establishmentId,
        ownerUser.token,
        'llave-ajena',
      ).expect(403);
      expect(foreign.body.code).toBe('TENANT_FORBIDDEN');

      // El Maestro (platform-admin) sí.
      const maestro = await registerUser('portal-maestro');
      await assignPlatformAdmin(maestro.userId);
      const asAdmin = await request(server())
        .post('/api/v1/auth/login')
        .set('Origin', ORIGIN)
        .set('X-Forwarded-For', nextIp())
        .send({ email: maestro.email, password: PASSWORD })
        .expect(200);

      const adminRotation = await putTransferKey(
        establishmentId,
        asAdmin.body.accessToken as string,
        'llave-maestro-2026',
      ).expect(200);
      expect(adminRotation.body.transferKey).toBe('llave-maestro-2026');

      const stored = await prisma.establishment.findUniqueOrThrow({
        where: { id: establishmentId },
        select: { transferKey: true },
      });
      expect(stored.transferKey).toBe('llave-maestro-2026');
    });
  });
});

/**
 * Rollback real: la sede se cae **después** de insertar el usuario dentro de la
 * misma transacción. El alta debe responder error y no dejar ni usuario ni
 * perfil ni sede.
 */
describe('POST /portal/owner-onboarding rollback (e2e)', () => {
  let rollbackApp: INestApplication;
  let rollbackPrisma: PrismaService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(AUTHORIZATION_SERVICE)
      .useValue(fakePdp)
      .overrideProvider(EstablishmentsService)
      .useValue({
        createForNewOwner: jest.fn().mockRejectedValue(
          new AppError(500, 'FORCED_FAILURE', 'Fallo simulado al crear la sede.'),
        ),
      })
      .compile();

    rollbackApp = moduleRef.createNestApplication();
    configureApp(rollbackApp, rollbackApp.get(AppConfigService), {
      swagger: false,
    });
    await rollbackApp.init();
    rollbackPrisma = rollbackApp.get(PrismaService);
  });

  afterAll(async () => {
    await rollbackApp.close();
  });

  it('revierte usuario, perfil y membresía cuando la sede falla', async () => {
    const email = `e2e-rollback-${Date.now()}@example.com`;
    const slug = `e2e-rollback-${Date.now().toString(36)}`;
    const nationalId = '1099555001';

    const response = await request(rollbackApp.getHttpServer())
      .post('/api/v1/portal/owner-onboarding')
      .set('Origin', ORIGIN)
      .set('X-Forwarded-For', nextIp())
      .send({
        user: {
          email,
          nationalId,
          displayName: 'Rollback Ríos',
          password: 'una-frase-bien-larga-2026',
        },
        establishment: {
          name: 'Cancha Rollback',
          slug,
          transferKey: TRANSFER_KEY,
        },
      })
      .expect(500);

    expect(response.body.code).toBe('FORCED_FAILURE');

    await expect(
      rollbackPrisma.user.findUnique({ where: { email }, select: { id: true } }),
    ).resolves.toBeNull();
    await expect(
      rollbackPrisma.profile.findFirst({
        where: { nationalId },
        select: { id: true },
      }),
    ).resolves.toBeNull();
    await expect(
      rollbackPrisma.establishment.findUnique({
        where: { slug },
        select: { id: true },
      }),
    ).resolves.toBeNull();
    await expect(
      rollbackPrisma.verificationToken.count({ where: { user: { email } } }),
    ).resolves.toBe(0);
  });
});
