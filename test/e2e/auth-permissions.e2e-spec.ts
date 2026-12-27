import { MembershipStatus, PermissionScope } from '@prisma/client';
import request from 'supertest';
import { E2E_ORIGIN } from './support/e2e-fixtures';
import {
  addE2eStaff,
  assignE2ePlatformAdmin,
  closeUsersE2eApp,
  createE2eEstablishment,
  e2ePrisma,
  e2eServer,
  initUsersE2eApp,
  invalidateE2ePermissions,
  registerE2eUser,
  withE2eBearer,
  type TestUser,
} from './support/e2e-users-harness';

jest.setTimeout(120_000);

const PATH = '/api/v1/auth/me/permissions';

let owner: TestUser;
let staff: TestUser;
let player: TestUser;
let player2: TestUser;
let admin: TestUser;
let otherOwner: TestUser;
let establishmentId: string;
let foreignEstablishmentId: string;
let staffMembershipId: string;

function snapshot(token: string, establishmentId?: string) {
  const query = establishmentId
    ? `?establishmentId=${establishmentId}`
    : '';
  return withE2eBearer(request(e2eServer()).get(`${PATH}${query}`), token);
}

describe('GET /auth/me/permissions (e2e)', () => {
  beforeAll(async () => {
    await initUsersE2eApp({ truncateUsers: true });

    owner = await registerE2eUser('perms-owner');
    staff = await registerE2eUser('perms-staff');
    player = await registerE2eUser('perms-player');
    player2 = await registerE2eUser('perms-player-2');
    admin = await registerE2eUser('perms-admin');
    otherOwner = await registerE2eUser('perms-other-owner');

    await assignE2ePlatformAdmin(admin.userId);

    const establishment = await createE2eEstablishment(
      admin.token,
      'permissions',
      owner.userId,
    );
    establishmentId = establishment.id;

    const staffMembership = await addE2eStaff(
      owner.token,
      establishmentId,
      staff.userId,
    );
    staffMembershipId = staffMembership.id;

    const foreign = await createE2eEstablishment(
      admin.token,
      'permissions-foreign',
      otherOwner.userId,
    );
    foreignEstablishmentId = foreign.id;
  });

  afterAll(async () => {
    await closeUsersE2eApp();
  });

  it('devuelve el contexto global del jugador sin identidad ni datos de usuario', async () => {
    const response = await snapshot(player.token).expect(200);

    expect(response.body).toMatchObject({
      establishmentId: null,
      role: 'player',
      membershipStatus: null,
      isPlatformAdmin: false,
      permissions: {
        'booking:read': PermissionScope.own,
        'booking:create': PermissionScope.own,
        'booking:cancel': PermissionScope.own,
        'chat:read': PermissionScope.own,
        'chat:send': PermissionScope.own,
      },
    });
    expect(response.body).not.toHaveProperty('userId');
    expect(JSON.stringify(response.body)).not.toContain(player.userId);
    expect(response.headers['cache-control']).toBe('private, no-cache');
    expect(response.headers.vary).toContain('Authorization');
    expect(response.headers.vary).toContain('Cookie');
    expect(response.headers.etag).toMatch(/^"sha256:[0-9a-f]{64}"$/);
    expect(response.headers['x-permissions-version']).toBe(
      response.body.version,
    );
  });

  it('distingue Dueño y Administrador en la sede y cambia el ETag', async () => {
    const ownerResponse = await snapshot(owner.token, establishmentId).expect(
      200,
    );
    const staffResponse = await snapshot(staff.token, establishmentId).expect(
      200,
    );

    expect(ownerResponse.body).toMatchObject({
      establishmentId,
      role: 'owner',
      membershipStatus: MembershipStatus.active,
      isPlatformAdmin: false,
    });
    expect(ownerResponse.body.permissions['establishment:update']).toBe(
      PermissionScope.establishment,
    );
    expect(ownerResponse.body.permissions['membership:manage']).toBe(
      PermissionScope.establishment,
    );

    expect(staffResponse.body).toMatchObject({
      establishmentId,
      role: 'staff',
      membershipStatus: MembershipStatus.active,
      isPlatformAdmin: false,
    });
    expect(staffResponse.body.permissions['establishment:update']).toBeUndefined();
    expect(staffResponse.body.permissions['membership:read']).toBeUndefined();
    expect(staffResponse.body.permissions['booking:manage']).toBe(
      PermissionScope.establishment,
    );

    expect(staffResponse.headers.etag).not.toBe(ownerResponse.headers.etag);
  });

  it('responde 304 con ETag fuerte y débil, sin cuerpo', async () => {
    const first = await snapshot(owner.token, establishmentId).expect(200);
    const etag = first.headers.etag as string;

    const exact = await snapshot(owner.token, establishmentId)
      .set('If-None-Match', etag)
      .expect(304);
    expect(exact.text).toBe('');
    expect(exact.headers.etag).toBe(etag);

    const weak = await snapshot(owner.token, establishmentId)
      .set('If-None-Match', `W/${etag}`)
      .expect(304);
    expect(weak.text).toBe('');
  });

  it('un ETag de otro usuario con distinto contenido devuelve 200', async () => {
    const playerResponse = await snapshot(player.token).expect(200);
    const staffResponse = await snapshot(staff.token, establishmentId)
      .set('If-None-Match', playerResponse.headers.etag as string)
      .expect(200);

    expect(staffResponse.body.role).toBe('staff');
    expect(staffResponse.body.permissions['booking:manage']).toBe(
      PermissionScope.establishment,
    );
  });

  it('dos jugadores con el mismo contenido comparten ETag sin filtrar identidad', async () => {
    const first = await snapshot(player.token).expect(200);
    const second = await snapshot(player2.token)
      .set('If-None-Match', first.headers.etag as string)
      .expect(304);

    expect(second.text).toBe('');
    expect(first.body).not.toHaveProperty('userId');
  });

  it('una sede ajena y una inexistente responden como sin membresía', async () => {
    const foreign = await snapshot(owner.token, foreignEstablishmentId).expect(
      200,
    );
    const missing = await snapshot(
      owner.token,
      '99999999-9999-4999-8999-999999999999',
    ).expect(200);

    await withE2eBearer(
      request(e2eServer()).get(`/api/v1/establishments/${foreignEstablishmentId}/subscription`),
      owner.token,
    ).expect(403);

    for (const response of [foreign, missing]) {
      expect(response.body.role).toBe('player');
      expect(response.body.membershipStatus).toBeNull();
      expect(response.body.permissions).toEqual({
        'booking:read': PermissionScope.own,
        'booking:create': PermissionScope.own,
        'booking:cancel': PermissionScope.own,
        'chat:read': PermissionScope.own,
        'chat:send': PermissionScope.own,
        'call:create': PermissionScope.own,
        'call:read': PermissionScope.own,
        'call:join': PermissionScope.own,
        'eventos:read': PermissionScope.own,
        'eventos:register': PermissionScope.own,
        'plan:read': PermissionScope.own,
      });
    }
  });

  it('refleja una membresía no activa sin conceder permisos tenant', async () => {
    const active = await snapshot(staff.token, establishmentId).expect(200);

    await e2ePrisma().membership.update({
      where: { id: staffMembershipId },
      data: { status: MembershipStatus.suspended },
    });
    invalidateE2ePermissions();

    const suspended = await snapshot(staff.token, establishmentId).expect(200);
    expect(suspended.body).toMatchObject({
      role: 'staff',
      membershipStatus: MembershipStatus.suspended,
      isPlatformAdmin: false,
    });
    expect(suspended.body.permissions).toEqual({
      'booking:read': PermissionScope.own,
      'booking:create': PermissionScope.own,
      'booking:cancel': PermissionScope.own,
      'chat:read': PermissionScope.own,
      'chat:send': PermissionScope.own,
      'call:create': PermissionScope.own,
      'call:read': PermissionScope.own,
      'call:join': PermissionScope.own,
      'eventos:read': PermissionScope.own,
      'eventos:register': PermissionScope.own,
      'plan:read': PermissionScope.own,
    });
    expect(suspended.headers.etag).not.toBe(active.headers.etag);
    await withE2eBearer(
      request(e2eServer()).get(`/api/v1/establishments/${establishmentId}/subscription`),
      staff.token,
    ).expect(403);

    await e2ePrisma().membership.update({
      where: { id: staffMembershipId },
      data: { status: MembershipStatus.active },
    });
    invalidateE2ePermissions();
  });

  it('el Maestro recibe platform_admin y todos los códigos en cualquier sede', async () => {
    const global = await snapshot(admin.token).expect(200);
    expect(global.body).toMatchObject({
      establishmentId: null,
      role: 'platform_admin',
      membershipStatus: null,
      isPlatformAdmin: true,
    });
    expect(global.body.permissions['establishment:create']).toBe(
      PermissionScope.platform,
    );
    expect(global.body.permissions['payment:settle']).toBe(
      PermissionScope.platform,
    );

    const tenant = await snapshot(admin.token, establishmentId).expect(200);
    expect(tenant.body).toMatchObject({
      establishmentId,
      role: 'platform_admin',
      membershipStatus: null,
      isPlatformAdmin: true,
    });
    expect(tenant.body.permissions['booking:confirm']).toBe(
      PermissionScope.platform,
    );
  });

  it('expone ETag y X-Permissions-Version por CORS', async () => {
    const response = await snapshot(player.token)
      .set('Origin', E2E_ORIGIN)
      .expect(200);

    const exposed = String(
      response.headers['access-control-expose-headers'] ?? '',
    ).toLowerCase();
    expect(exposed).toContain('etag');
    expect(exposed).toContain('x-permissions-version');
  });

  it('permite If-None-Match en el preflight CORS', async () => {
    const response = await request(e2eServer())
      .options(PATH)
      .set('Origin', E2E_ORIGIN)
      .set('Access-Control-Request-Method', 'GET')
      .set('Access-Control-Request-Headers', 'if-none-match')
      .expect(204);

    expect(
      String(response.headers['access-control-allow-headers']).toLowerCase(),
    ).toContain('if-none-match');
  });

  it('rechaza sin access token', async () => {
    await request(e2eServer())
      .get(PATH)
      .set('Origin', E2E_ORIGIN)
      .expect(401);
  });
});
