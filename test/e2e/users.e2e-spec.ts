import { UserStatus } from '@prisma/client';
import request from 'supertest';
import { E2E_MISSING_USER_ID, E2E_ORIGIN, E2E_TEST_PASSWORD } from './support/e2e-fixtures';
import {
  addE2eStaff,
  assignE2ePlatformAdmin,
  changeE2eMemberStatus,
  changeE2ePlatformStatus,
  closeUsersE2eApp,
  countE2eActiveRefreshTokens,
  countE2eActiveSessions,
  createE2eEstablishment,
  e2eNextIp,
  e2ePrisma,
  e2eServer,
  initUsersE2eApp,
  loginE2eUser,
  registerE2eUser,
  withE2eBearer,
  type EstablishmentBody,
  type MembershipBody,
  type TestUser,
} from './support/e2e-users-harness';

jest.setTimeout(60_000);

const ORIGIN = E2E_ORIGIN;
const PASSWORD = E2E_TEST_PASSWORD;
const MISSING_USER = E2E_MISSING_USER_ID;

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
    await initUsersE2eApp({ truncateUsers: true });

    admin = await registerE2eUser('admin');
    await assignE2ePlatformAdmin(admin.userId);
    admin = { ...admin, ...(await loginE2eUser(admin.email)) };

    owner1 = await registerE2eUser('owner1');
    owner2 = await registerE2eUser('owner2');
    owner3 = await registerE2eUser('owner3');
    staff1 = await registerE2eUser('staff1');
    staff2 = await registerE2eUser('staff2');
    player = await registerE2eUser('player');

    e1 = await createE2eEstablishment(admin.token, 'e1', owner1.userId);
    e2 = await createE2eEstablishment(admin.token, 'e2', owner2.userId);
    await createE2eEstablishment(admin.token, 'e3', owner3.userId);

    staff1Membership = await addE2eStaff(owner1.token, e1.id, staff1.userId);
    await addE2eStaff(owner2.token, e2.id, staff2.userId);
    owner1MembershipId = e1.owner?.membershipId as string;
    expect(owner1MembershipId).toEqual(expect.any(String));
  });

  afterAll(async () => {
    await closeUsersE2eApp();
  });

  describe('plataforma', () => {
    it('suspende al usuario, revoca sesiones y bloquea el login', async () => {
      const mobile = await loginE2eUser(staff1.email, 'mobile');
      expect(mobile.refreshToken).toEqual(expect.any(String));
      expect(await countE2eActiveSessions(staff1.userId)).toBeGreaterThan(0);

      const suspended = await changeE2ePlatformStatus(
        admin.token,
        staff1.userId,
        'suspended',
      ).expect(200);

      expect(suspended.body).toMatchObject({
        id: staff1.userId,
        email: staff1.email,
        status: UserStatus.suspended,
      });

      expect(await countE2eActiveSessions(staff1.userId)).toBe(0);
      expect(await countE2eActiveRefreshTokens(staff1.userId)).toBe(0);

      const refused = await request(e2eServer())
        .post('/api/v1/auth/refresh')
        .set('Origin', ORIGIN)
        .set('X-Forwarded-For', e2eNextIp())
        .send({ refreshToken: mobile.refreshToken, client: 'mobile' })
        .expect(401);
      expect(refused.body.code).toBe('SESSION_EXPIRED');

      const blockedLogin = await request(e2eServer())
        .post('/api/v1/auth/login')
        .set('Origin', ORIGIN)
        .set('X-Forwarded-For', e2eNextIp())
        .send({ email: staff1.email, password: PASSWORD })
        .expect(403);
      expect(blockedLogin.body.code).toBe('ACCOUNT_SUSPENDED');
    });

    it('repetir la suspensión es idempotente y no falla', async () => {
      const again = await changeE2ePlatformStatus(
        admin.token,
        staff1.userId,
        'suspended',
      ).expect(200);
      expect(again.body.status).toBe(UserStatus.suspended);
    });

    it('reactiva la cuenta y permite iniciar sesión de nuevo', async () => {
      const reactivated = await changeE2ePlatformStatus(
        admin.token,
        staff1.userId,
        'active',
      ).expect(200);
      expect(reactivated.body.status).toBe(UserStatus.active);

      const session = await loginE2eUser(staff1.email);
      staff1 = { ...staff1, token: session.token };
      expect(session.userId).toBe(staff1.userId);
    });
  });

  describe('dueño de establecimiento', () => {
    it('bloquea a un staff activo de su sede y revoca sus sesiones', async () => {
      const before = await countE2eActiveSessions(staff1.userId);
      expect(before).toBeGreaterThan(0);

      const blocked = await changeE2eMemberStatus(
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
      expect(await countE2eActiveSessions(staff1.userId)).toBe(0);

      const blockedLogin = await request(e2eServer())
        .post('/api/v1/auth/login')
        .set('Origin', ORIGIN)
        .set('X-Forwarded-For', e2eNextIp())
        .send({ email: staff1.email, password: PASSWORD })
        .expect(403);
      expect(blockedLogin.body.code).toBe('ACCOUNT_SUSPENDED');
    });

    it('reactiva al staff de su sede', async () => {
      const reactivated = await changeE2eMemberStatus(
        owner1.token,
        e1.id,
        staff1Membership.id,
        'active',
      ).expect(200);
      expect(reactivated.body.status).toBe(UserStatus.active);

      const session = await loginE2eUser(staff1.email);
      staff1 = { ...staff1, token: session.token };
    });

    it('no puede bloquear a un owner de su sede', async () => {
      const denied = await changeE2eMemberStatus(
        owner1.token,
        e1.id,
        owner1MembershipId,
        'suspended',
      ).expect(403);
      expect(denied.body.code).toBe('PERMISSION_DENIED');

      const status = await e2ePrisma().user.findUnique({
        where: { id: owner1.userId },
        select: { status: true },
      });
      expect(status?.status).toBe(UserStatus.active);
    });

    it('no puede tocar una membresía de otra sede', async () => {
      const memberships = await withE2eBearer(
        request(e2eServer()).get(`/api/v1/establishments/${e2.id}/memberships`),
        owner2.token,
      ).expect(200);
      const staff2Membership = (memberships.body as MembershipBody[]).find(
        (membership) => membership.userId === staff2.userId,
      );
      expect(staff2Membership).toBeDefined();

      const denied = await changeE2eMemberStatus(
        owner1.token,
        e1.id,
        staff2Membership?.id as string,
        'suspended',
      ).expect(404);
      expect(denied.body.code).toBe('MEMBERSHIP_NOT_FOUND');
    });

    it('no puede entrar a la ruta de membresías de otra sede', async () => {
      const denied = await changeE2eMemberStatus(
        owner1.token,
        e2.id,
        staff1Membership.id,
        'suspended',
      ).expect(403);
      expect(denied.body.code).toBe('TENANT_FORBIDDEN');
    });

    it('no puede bloquear a un usuario que es owner en otra sede', async () => {
      await addE2eStaff(owner1.token, e1.id, owner3.userId);

      const memberships = await withE2eBearer(
        request(e2eServer()).get(`/api/v1/establishments/${e1.id}/memberships`),
        owner1.token,
      ).expect(200);
      const owner3Membership = (memberships.body as MembershipBody[]).find(
        (membership) => membership.userId === owner3.userId,
      );
      expect(owner3Membership).toBeDefined();

      const denied = await changeE2eMemberStatus(
        owner1.token,
        e1.id,
        owner3Membership?.id as string,
        'suspended',
      ).expect(403);
      expect(denied.body.code).toBe('PERMISSION_DENIED');

      const status = await e2ePrisma().user.findUnique({
        where: { id: owner3.userId },
        select: { status: true },
      });
      expect(status?.status).toBe(UserStatus.active);
    });
  });

  describe('autorización', () => {
    it('staff y jugador no pueden usar la ruta de plataforma', async () => {
      for (const user of [staff1, player, owner1]) {
        const denied = await changeE2ePlatformStatus(
          user.token,
          owner2.userId,
          'suspended',
        ).expect(403);
        expect(denied.body.code).toBe('PERMISSION_DENIED');
      }
    });

    it('un jugador sin membresía recibe 403 del tenant guard', async () => {
      const denied = await changeE2eMemberStatus(
        player.token,
        e1.id,
        staff1Membership.id,
        'suspended',
      ).expect(403);
      expect(denied.body.code).toBe('TENANT_FORBIDDEN');
    });

    it('un staff no puede bloquear usuarios de su sede', async () => {
      const denied = await changeE2eMemberStatus(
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
      const invalid = await changeE2ePlatformStatus(
        admin.token,
        staff1.userId,
        'deleted',
      ).expect(400);
      expect(invalid.body.code).toBe('VALIDATION_ERROR');
    });

    it('devuelve 404 si el usuario no existe', async () => {
      const missing = await changeE2ePlatformStatus(
        admin.token,
        MISSING_USER,
        'suspended',
      ).expect(404);
      expect(missing.body.code).toBe('USER_NOT_FOUND');
    });

    it('no permite que un administrador cambie el estado de su propia cuenta', async () => {
      const denied = await changeE2ePlatformStatus(
        admin.token,
        admin.userId,
        'suspended',
      ).expect(409);
      expect(denied.body.code).toBe('CANNOT_CHANGE_OWN_STATUS');
    });
  });
});