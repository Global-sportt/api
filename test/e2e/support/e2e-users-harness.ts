import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { GroupScope } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { configureApp } from '@/app.setup';
import { AppConfigService } from '@/config/app-config.service';
import { PermissionResolver } from '@/common/authz/permission-resolver.service';
import {
  AUTHORIZATION_SERVICE,
  PLAN_KIND,
  type AuthorizationService,
} from '@/common/authz/authorization.types';
import { PrismaService } from '@/prisma/prisma.service';
import { E2E_ORIGIN, E2E_TEST_PASSWORD } from './e2e-fixtures';
import { buildE2eRegisterBody } from './e2e-register-body';

export const E2E_PASSWORD = E2E_TEST_PASSWORD;
export const E2E_ORIGIN_HEADER = E2E_ORIGIN;

export interface TestUser {
  userId: string;
  email: string;
  token: string;
}

export interface EstablishmentBody {
  id: string;
  owner?: { membershipId: string; userId: string };
}

export interface MembershipBody {
  id: string;
  userId: string;
  status: string;
  groups: Array<{ slug: string }>;
}

const fakePdp: AuthorizationService = {
  async can(principal, resourceKind, action): Promise<boolean> {
    return principal.permissions[`${resourceKind}:${action}`] !== undefined;
  },
  async plan() {
    return { kind: PLAN_KIND.ALWAYS_DENIED };
  },
};

let app: INestApplication;
let prisma: PrismaService;
let ipCounter = 500;

export function e2eServer() {
  return app.getHttpServer();
}

export function e2ePrisma(): PrismaService {
  return prisma;
}

/** Contenedor compilado, para resolver servicios de la app en un spec. */
export function e2eApp(): INestApplication {
  return app;
}

/** Invalida la caché del resolver tras una mutación directa en la base. */
export function invalidateE2ePermissions(): void {
  app.get(PermissionResolver).invalidate();
}

export function e2eNextIp(): string {
  ipCounter += 1;
  return `10.55.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`;
}

export async function initUsersE2eApp(options?: {
  truncateUsers?: boolean;
}): Promise<void> {
  const builder = Test.createTestingModule({ imports: [AppModule] });

  if (process.env.E2E_REAL_CERBOS !== '1') {
    builder.overrideProvider(AUTHORIZATION_SERVICE).useValue(fakePdp);
  }

  const moduleRef = await builder.compile();
  app = moduleRef.createNestApplication();
  configureApp(app, app.get(AppConfigService), { swagger: false });
  await app.init();
  prisma = app.get(PrismaService);

  if (options?.truncateUsers) {
    await prisma.establishment.deleteMany();
    await prisma.$executeRawUnsafe(
      'TRUNCATE TABLE "auth_events", "oauth_states", "refresh_tokens", "sessions", "verification_tokens", "oauth_accounts", "profiles", "users" RESTART IDENTITY CASCADE',
    );
  }
}

export async function closeUsersE2eApp(): Promise<void> {
  await app.close();
}

export async function registerE2eUser(label: string): Promise<TestUser> {
  const ip = e2eNextIp();
  const email = `e2e-status-${label}-${Date.now()}-${ipCounter}@example.com`;

  const registered = await request(e2eServer())
    .post('/api/v1/auth/register')
    .set('Origin', E2E_ORIGIN_HEADER)
    .set('X-Forwarded-For', ip)
    .send(
      buildE2eRegisterBody(email, E2E_PASSWORD, label),
    )
    .expect(201);

  const verificationToken = registered.body?.dev?.verificationToken as string;
  expect(typeof verificationToken).toBe('string');

  await request(e2eServer())
    .post('/api/v1/auth/verify-email')
    .set('Origin', E2E_ORIGIN_HEADER)
    .set('X-Forwarded-For', ip)
    .send({ token: verificationToken })
    .expect(200);

  const login = await request(e2eServer())
    .post('/api/v1/auth/login')
    .set('Origin', E2E_ORIGIN_HEADER)
    .set('X-Forwarded-For', e2eNextIp())
    .send({ email, password: E2E_PASSWORD })
    .expect(200);

  return {
    userId: login.body.user.id as string,
    email,
    token: login.body.accessToken as string,
  };
}

export async function loginE2eUser(
  email: string,
  client: 'web' | 'mobile' = 'web',
): Promise<{ token: string; userId: string; refreshToken?: string }> {
  const response = await request(e2eServer())
    .post('/api/v1/auth/login')
    .set('Origin', E2E_ORIGIN_HEADER)
    .set('X-Forwarded-For', e2eNextIp())
    .send({ email, password: E2E_PASSWORD, client })
    .expect(200);

  return {
    token: response.body.accessToken as string,
    userId: response.body.user.id as string,
    refreshToken: response.body.refreshToken as string | undefined,
  };
}

export async function assignE2ePlatformAdmin(userId: string): Promise<void> {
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

function withBearer(requestBuilder: request.Test, token: string): request.Test {
  return requestBuilder
    .set('Authorization', `Bearer ${token}`)
    .set('Origin', E2E_ORIGIN_HEADER);
}

export async function createE2eEstablishment(
  adminToken: string,
  label: string,
  ownerUserId: string,
): Promise<EstablishmentBody> {
  const response = await withBearer(
    request(e2eServer())
      .post('/api/v1/admin/establishments')
      .send({
        name: `E2E Status ${label}`,
        slug: `e2e-status-${label}-${Date.now()}`,
        timezone: 'America/Bogota',
        currency: 'COP',
        transferKey: 'E2E-Status-Transfer-Key',
        address: 'Calle 100 #10-20',
        city: 'Bogotá',
        contactEmail: `contacto-${label}@sede-e2e.example`,
        contactPhone: '+57 601 555 0101',
        sport: 'futbol',
        ownerUserId,
      }),
    adminToken,
  ).expect(201);

  return response.body as EstablishmentBody;
}

export async function addE2eStaff(
  ownerToken: string,
  establishmentId: string,
  userId: string,
): Promise<MembershipBody> {
  const response = await withBearer(
    request(e2eServer())
      .post(`/api/v1/establishments/${establishmentId}/memberships`)
      .send({ userId, groupSlug: 'staff' }),
    ownerToken,
  ).expect(201);

  return response.body as MembershipBody;
}

export function changeE2ePlatformStatus(
  token: string,
  userId: string,
  status: string,
): request.Test {
  return withBearer(
    request(e2eServer())
      .patch(`/api/v1/admin/users/${userId}/status`)
      .send({ status }),
    token,
  );
}

export function changeE2eMemberStatus(
  token: string,
  establishmentId: string,
  membershipId: string,
  status: string,
): request.Test {
  return withBearer(
    request(e2eServer())
      .patch(
        `/api/v1/establishments/${establishmentId}/memberships/${membershipId}/user-status`,
      )
      .send({ status }),
    token,
  );
}

export function withE2eBearer(
  requestBuilder: request.Test,
  token: string,
): request.Test {
  return withBearer(requestBuilder, token);
}

/**
 * Borra los eventos de autenticación de las personas de la corrida. La FK de
 * `auth_events` hacia `users` es `ON DELETE SET NULL`: si solo se borran las
 * personas, los eventos quedan huérfanos y el identificador cifrado de su
 * correo sigue en la base.
 */
export async function deleteE2eAuthEvents(userIds: string[]): Promise<void> {
  if (userIds.length === 0) return;
  await prisma.authEvent.deleteMany({ where: { userId: { in: userIds } } });
}

export async function countE2eActiveSessions(userId: string): Promise<number> {
  return prisma.session.count({ where: { userId, revokedAt: null } });
}

export async function countE2eActiveRefreshTokens(
  userId: string,
): Promise<number> {
  return prisma.refreshToken.count({
    where: { revokedAt: null, session: { userId } },
  });
}