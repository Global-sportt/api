import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { GroupScope, UserStatus } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { AppConfigService } from '../src/config/app-config.service';
import {
  AUTHORIZATION_SERVICE,
  PLAN_KIND,
  type AuthorizationService,
} from '../src/common/authz/authorization.types';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  E2E_ALT_PASSWORD,
  E2E_MISSING_USER_ID,
  E2E_ORIGIN,
  E2E_TEST_PASSWORD,
  E2E_WEAK_PASSWORD_SAMPLE,
} from './e2e-fixtures';

jest.setTimeout(60_000);

const ORIGIN = E2E_ORIGIN;
const PASSWORD = E2E_TEST_PASSWORD;
const MISSING_USER = E2E_MISSING_USER_ID;

/**
 * El PDP real es el sujeto de la prueba cuando E2E_REAL_CERBOS=1. El doble
 * solo evalúa el mapa de permisos resuelto y se usa para poder correr la
 * suite sin el proceso Cerbos; no sustituye tenancy, Prisma ni auth.
 */
const fakePdp: AuthorizationService = {
  async can(principal, resourceKind, action): Promise<boolean> {
    return principal.permissions[`${resourceKind}:${action}`] !== undefined;
  },
  async plan() {
    return { kind: PLAN_KIND.ALWAYS_DENIED };
  },
};

interface TestUser {
  userId: string;
  email: string;
  token: string;
}

interface EstablishmentBody {
  id: string;
  owner?: { membershipId: string; userId: string };
}

interface MembershipBody {
  id: string;
  userId: string;
  status: string;
  groups: Array<{ slug: string }>;
}

let app: INestApplication;
let prisma: PrismaService;
let ipCounter = 500;

function server() {
  return app.getHttpServer();
}

function nextIp(): string {
  ipCounter += 1;
  return `10.55.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`;
}

async function registerUser(label: string): Promise<TestUser> {
  const ip = nextIp();
  const email = `e2e-status-${label}-${Date.now()}-${ipCounter}@example.com`;

  const registered = await request(server())
    .post('/api/v1/auth/register')
    .set('Origin', ORIGIN)
    .set('X-Forwarded-For', ip)
    .send({ email, password: PASSWORD, displayName: label })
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
  };
}

async function login(
  email: string,
  client: 'web' | 'mobile' = 'web',
): Promise<{ token: string; userId: string; refreshToken?: string }> {
  const response = await request(server())
    .post('/api/v1/auth/login')
    .set('Origin', ORIGIN)
    .set('X-Forwarded-For', nextIp())
    .send({ email, password: PASSWORD, client })
    .expect(200);

  return {
    token: response.body.accessToken as string,
    userId: response.body.user.id as string,
    refreshToken: response.body.refreshToken as string | undefined,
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

function bearer(requestBuilder: request.Test, token: string): request.Test {
  return requestBuilder
    .set('Authorization', `Bearer ${token}`)
    .set('Origin', ORIGIN);
}

async function createEstablishment(
  adminToken: string,
  label: string,
  ownerUserId: string,
): Promise<EstablishmentBody> {
  const response = await bearer(
    request(server())
      .post('/api/v1/admin/establishments')
      .send({
        name: `E2E Status ${label}`,
        slug: `e2e-status-${label}-${Date.now()}`,
        timezone: 'America/Bogota',
        currency: 'COP',
        ownerUserId,
      }),
    adminToken,
  ).expect(201);

  return response.body as EstablishmentBody;
}

async function addStaff(
  ownerToken: string,
  establishmentId: string,
  userId: string,
): Promise<MembershipBody> {
  const response = await bearer(
    request(server())
      .post(`/api/v1/establishments/${establishmentId}/memberships`)
      .send({ userId, groupSlug: 'staff' }),
    ownerToken,
  ).expect(201);

  return response.body as MembershipBody;
}

function changePlatformStatus(
  token: string,
  userId: string,
  status: string,
): request.Test {
  return bearer(
    request(server())
      .patch(`/api/v1/admin/users/${userId}/status`)
      .send({ status }),
    token,
  );
}

function listAdminUsers(token: string): request.Test {
  return bearer(request(server()).get('/api/v1/admin/users'), token);
}

function resetUserPassword(
  token: string,
  userId: string,
  password: string,
): request.Test {
  return bearer(
    request(server())
      .post(`/api/v1/admin/users/${userId}/password`)
      .send({ password }),
    token,
  );
}

function changeMemberStatus(
  token: string,
  establishmentId: string,
  membershipId: string,
  status: string,
): request.Test {
  return bearer(
    request(server())
      .patch(
        `/api/v1/establishments/${establishmentId}/memberships/${membershipId}/user-status`,
      )
      .send({ status }),
    token,
  );
}

async function activeSessions(userId: string): Promise<number> {
  return prisma.session.count({ where: { userId, revokedAt: null } });
}

async function activeRefreshTokens(userId: string): Promise<number> {
  return prisma.refreshToken.count({
    where: { revokedAt: null, session: { userId } },
  });
}

describe('Bloqueo y reactivación de usuarios (e2e)', () => {
  let admin: TestUser;
  let owner1: TestUser;
  let owner2: TestUser;
  let owner3: TestUser;
  let staff1: TestUser;
  let staff2: TestUser;
  let player: TestUser;
  let e1: EstablishmentBody;
  let e2: EstablishmentBody;
  let staff1Membership: MembershipBody;
  let owner1MembershipId: string;

  beforeAll(async () => {
    const builder = Test.createTestingModule({ imports: [AppModule] });

    if (process.env.E2E_REAL_CERBOS !== '1') {
      builder
        .overrideProvider(AUTHORIZATION_SERVICE)
        .useValue(fakePdp);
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

    admin = await registerUser('admin');
    await assignPlatformAdmin(admin.userId);
    admin = { ...admin, ...(await login(admin.email)) };

    owner1 = await registerUser('owner1');
    owner2 = await registerUser('owner2');
    owner3 = await registerUser('owner3');
    staff1 = await registerUser('staff1');
    staff2 = await registerUser('staff2');
    player = await registerUser('player');

    e1 = await createEstablishment(admin.token, 'e1', owner1.userId);
    e2 = await createEstablishment(admin.token, 'e2', owner2.userId);
    await createEstablishment(admin.token, 'e3', owner3.userId);

    staff1Membership = await addStaff(owner1.token, e1.id, staff1.userId);
    await addStaff(owner2.token, e2.id, staff2.userId);
    owner1MembershipId = e1.owner?.membershipId as string;
    expect(owner1MembershipId).toEqual(expect.any(String));
  });

  afterAll(async () => {
    await app.close();
  });

  describe('plataforma', () => {
    it('suspende al usuario, revoca sesiones y bloquea el login', async () => {
      const mobile = await login(staff1.email, 'mobile');
      expect(mobile.refreshToken).toEqual(expect.any(String));
      expect(await activeSessions(staff1.userId)).toBeGreaterThan(0);

      const suspended = await changePlatformStatus(
        admin.token,
        staff1.userId,
        'suspended',
      ).expect(200);

      expect(suspended.body).toMatchObject({
        id: staff1.userId,
        email: staff1.email,
        status: UserStatus.suspended,
      });

      expect(await activeSessions(staff1.userId)).toBe(0);
      expect(await activeRefreshTokens(staff1.userId)).toBe(0);

      const refused = await request(server())
        .post('/api/v1/auth/refresh')
        .set('Origin', ORIGIN)
        .set('X-Forwarded-For', nextIp())
        .send({ refreshToken: mobile.refreshToken, client: 'mobile' })
        .expect(401);
      expect(refused.body.code).toBe('SESSION_EXPIRED');

      const blockedLogin = await request(server())
        .post('/api/v1/auth/login')
        .set('Origin', ORIGIN)
        .set('X-Forwarded-For', nextIp())
        .send({ email: staff1.email, password: PASSWORD })
        .expect(403);
      expect(blockedLogin.body.code).toBe('ACCOUNT_SUSPENDED');
    });

    it('repetir la suspensión es idempotente y no falla', async () => {
      const again = await changePlatformStatus(
        admin.token,
        staff1.userId,
        'suspended',
      ).expect(200);
      expect(again.body.status).toBe(UserStatus.suspended);
    });

    it('reactiva la cuenta y permite iniciar sesión de nuevo', async () => {
      const reactivated = await changePlatformStatus(
        admin.token,
        staff1.userId,
        'active',
      ).expect(200);
      expect(reactivated.body.status).toBe(UserStatus.active);

      const session = await login(staff1.email);
      staff1 = { ...staff1, token: session.token };
      expect(session.userId).toBe(staff1.userId);
    });
  });

  describe('dueño de establecimiento', () => {
    it('bloquea a un staff activo de su sede y revoca sus sesiones', async () => {
      const before = await activeSessions(staff1.userId);
      expect(before).toBeGreaterThan(0);

      const blocked = await changeMemberStatus(
        owner1.token,
        e1.id,
        staff1Membership.id,
        'suspended',
      ).expect(200);

      expect(blocked.body).toEqual({
        membershipId: staff1Membership.id,
        userId: staff1.userId,
        status: UserStatus.suspended,
      });
      expect(await activeSessions(staff1.userId)).toBe(0);

      const blockedLogin = await request(server())
        .post('/api/v1/auth/login')
        .set('Origin', ORIGIN)
        .set('X-Forwarded-For', nextIp())
        .send({ email: staff1.email, password: PASSWORD })
        .expect(403);
      expect(blockedLogin.body.code).toBe('ACCOUNT_SUSPENDED');
    });

    it('reactiva al staff de su sede', async () => {
      const reactivated = await changeMemberStatus(
        owner1.token,
        e1.id,
        staff1Membership.id,
        'active',
      ).expect(200);
      expect(reactivated.body.status).toBe(UserStatus.active);

      const session = await login(staff1.email);
      staff1 = { ...staff1, token: session.token };
    });

    it('no puede bloquear a un owner de su sede', async () => {
      const denied = await changeMemberStatus(
        owner1.token,
        e1.id,
        owner1MembershipId,
        'suspended',
      ).expect(403);
      expect(denied.body.code).toBe('PERMISSION_DENIED');

      const status = await prisma.user.findUnique({
        where: { id: owner1.userId },
        select: { status: true },
      });
      expect(status?.status).toBe(UserStatus.active);
    });

    it('no puede tocar una membresía de otra sede', async () => {
      const memberships = await bearer(
        request(server()).get(`/api/v1/establishments/${e2.id}/memberships`),
        owner2.token,
      ).expect(200);
      const staff2Membership = (memberships.body as MembershipBody[]).find(
        (membership) => membership.userId === staff2.userId,
      );
      expect(staff2Membership).toBeDefined();

      const denied = await changeMemberStatus(
        owner1.token,
        e1.id,
        staff2Membership?.id as string,
        'suspended',
      ).expect(404);
      expect(denied.body.code).toBe('MEMBERSHIP_NOT_FOUND');
    });

    it('no puede entrar a la ruta de membresías de otra sede', async () => {
      const denied = await changeMemberStatus(
        owner1.token,
        e2.id,
        staff1Membership.id,
        'suspended',
      ).expect(403);
      expect(denied.body.code).toBe('TENANT_FORBIDDEN');
    });

    it('no puede bloquear a un usuario que es owner en otra sede', async () => {
      await addStaff(owner1.token, e1.id, owner3.userId);

      const memberships = await bearer(
        request(server()).get(`/api/v1/establishments/${e1.id}/memberships`),
        owner1.token,
      ).expect(200);
      const owner3Membership = (memberships.body as MembershipBody[]).find(
        (membership) => membership.userId === owner3.userId,
      );
      expect(owner3Membership).toBeDefined();

      const denied = await changeMemberStatus(
        owner1.token,
        e1.id,
        owner3Membership?.id as string,
        'suspended',
      ).expect(403);
      expect(denied.body.code).toBe('PERMISSION_DENIED');

      const status = await prisma.user.findUnique({
        where: { id: owner3.userId },
        select: { status: true },
      });
      expect(status?.status).toBe(UserStatus.active);
    });
  });

  describe('autorización', () => {
    it('staff y jugador no pueden usar la ruta de plataforma', async () => {
      for (const user of [staff1, player, owner1]) {
        const denied = await changePlatformStatus(
          user.token,
          owner2.userId,
          'suspended',
        ).expect(403);
        expect(denied.body.code).toBe('PERMISSION_DENIED');
      }
    });

    it('un jugador sin membresía recibe 403 del tenant guard', async () => {
      const denied = await changeMemberStatus(
        player.token,
        e1.id,
        staff1Membership.id,
        'suspended',
      ).expect(403);
      expect(denied.body.code).toBe('TENANT_FORBIDDEN');
    });

    it('un staff no puede bloquear usuarios de su sede', async () => {
      const denied = await changeMemberStatus(
        staff1.token,
        e1.id,
        owner1MembershipId,
        'suspended',
      ).expect(403);
      expect(denied.body.code).toBe('PERMISSION_DENIED');
    });
  });

  describe('validación', () => {
    it('rechaza un estado fuera de active/suspended', async () => {
      const invalid = await changePlatformStatus(
        admin.token,
        staff1.userId,
        'deleted',
      ).expect(400);
      expect(invalid.body.code).toBe('VALIDATION_ERROR');
    });

    it('devuelve 404 si el usuario no existe', async () => {
      const missing = await changePlatformStatus(
        admin.token,
        MISSING_USER,
        'suspended',
      ).expect(404);
      expect(missing.body.code).toBe('USER_NOT_FOUND');
    });

    it('no permite que un administrador cambie el estado de su propia cuenta', async () => {
      const denied = await changePlatformStatus(
        admin.token,
        admin.userId,
        'suspended',
      ).expect(409);
      expect(denied.body.code).toBe('CANNOT_CHANGE_OWN_STATUS');
    });
  });
});

describe('Admin: directorio y contraseñas (e2e)', () => {
  let admin: TestUser;
  let owner1: TestUser;
  let player: TestUser;
  const NEW_PASSWORD = E2E_ALT_PASSWORD;

  beforeAll(async () => {
    admin = await registerUser('admin-pass');
    await assignPlatformAdmin(admin.userId);
    admin = { ...admin, ...(await login(admin.email)) };
    owner1 = await registerUser('owner-pass');
    player = await registerUser('player-pass');
  });

  it('403 sin permiso user:read o user:reset-password', async () => {
    for (const user of [owner1, player]) {
      const listDenied = await listAdminUsers(user.token).expect(403);
      expect(listDenied.body.code).toBe('PERMISSION_DENIED');

      const resetDenied = await resetUserPassword(
        user.token,
        player.userId,
        NEW_PASSWORD,
      ).expect(403);
      expect(resetDenied.body.code).toBe('PERMISSION_DENIED');
    }
  });

  it('el maestro lista usuarios y restablece la contraseña', async () => {
    const beforeSessions = await activeSessions(player.userId);
    expect(beforeSessions).toBeGreaterThan(0);

    const directory = await listAdminUsers(admin.token).expect(200);
    expect(Array.isArray(directory.body)).toBe(true);
    expect(
      (directory.body as Array<{ id: string }>).some(
        (entry) => entry.id === player.userId,
      ),
    ).toBe(true);

    const reset = await resetUserPassword(
      admin.token,
      player.userId,
      NEW_PASSWORD,
    ).expect(200);
    expect(reset.body.message).toMatch(/Contraseña actualizada/i);

    const afterSessions = await activeSessions(player.userId);
    expect(afterSessions).toBe(0);

    await request(server())
      .post('/api/v1/auth/login')
      .set('Origin', ORIGIN)
      .set('X-Forwarded-For', nextIp())
      .send({ email: player.email, password: PASSWORD })
      .expect(401);

    const loginAgain = await request(server())
      .post('/api/v1/auth/login')
      .set('Origin', ORIGIN)
      .set('X-Forwarded-For', nextIp())
      .send({ email: player.email, password: NEW_PASSWORD })
      .expect(200);
    expect(loginAgain.body.accessToken).toBeTruthy();
  });

  it('404 si el usuario no existe y 422 si la contraseña es débil', async () => {
    await resetUserPassword(admin.token, MISSING_USER, NEW_PASSWORD).expect(404);

    const weak = await resetUserPassword(
      admin.token,
      player.userId,
      E2E_WEAK_PASSWORD_SAMPLE,
    ).expect(422);
    expect(weak.body.code).toBe('WEAK_PASSWORD');
  });
});
