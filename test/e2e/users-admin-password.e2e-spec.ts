import {
  E2E_ALT_PASSWORD,
  E2E_MISSING_USER_ID,
  E2E_TEST_PASSWORD,
  E2E_WEAK_PASSWORD_SAMPLE,
} from './support/e2e-fixtures';
import {
  adminListUsers,
  adminResetPassword,
  expectLoginFailure,
  loginWithPassword,
} from './support/e2e-request';
import {
  assignE2ePlatformAdmin,
  closeUsersE2eApp,
  countE2eActiveSessions,
  e2eNextIp,
  e2eServer,
  initUsersE2eApp,
  loginE2eUser,
  registerE2eUser,
  type TestUser,
} from './support/e2e-users-harness';

jest.setTimeout(60_000);

describe('Admin: directorio y contraseñas (e2e)', () => {
  let admin: TestUser;
  let owner1: TestUser;
  let player: TestUser;

  beforeAll(async () => {
    await initUsersE2eApp({ truncateUsers: true });
    admin = await registerE2eUser('admin-pass');
    await assignE2ePlatformAdmin(admin.userId);
    const session = await loginE2eUser(admin.email);
    admin = { ...admin, token: session.token };
    owner1 = await registerE2eUser('owner-pass');
    player = await registerE2eUser('player-pass');
  });

  afterAll(async () => {
    await closeUsersE2eApp();
  });

  it('403 sin permiso user:read o user:reset-password', async () => {
    for (const user of [owner1, player]) {
      const listDenied = await adminListUsers(e2eServer(), user.token).expect(403);
      expect(listDenied.body.code).toBe('PERMISSION_DENIED');

      const resetDenied = await adminResetPassword(
        e2eServer(),
        user.token,
        player.userId,
        E2E_ALT_PASSWORD,
      ).expect(403);
      expect(resetDenied.body.code).toBe('PERMISSION_DENIED');
    }
  });

  it('el maestro lista usuarios y restablece la contraseña', async () => {
    expect(await countE2eActiveSessions(player.userId)).toBeGreaterThan(0);

    const directory = await adminListUsers(e2eServer(), admin.token).expect(200);
    expect(
      (directory.body as Array<{ id: string }>).some(
        (entry) => entry.id === player.userId,
      ),
    ).toBe(true);

    await adminResetPassword(
      e2eServer(),
      admin.token,
      player.userId,
      E2E_ALT_PASSWORD,
    ).expect(200);

    expect(await countE2eActiveSessions(player.userId)).toBe(0);

    await expectLoginFailure(
      e2eServer(),
      player.email,
      E2E_TEST_PASSWORD,
      e2eNextIp,
    );

    const accessToken = await loginWithPassword(
      e2eServer(),
      player.email,
      E2E_ALT_PASSWORD,
      e2eNextIp,
    );
    expect(accessToken).toBeTruthy();
  });

  it('404 si el usuario no existe y 422 si la contraseña es débil', async () => {
    await adminResetPassword(
      e2eServer(),
      admin.token,
      E2E_MISSING_USER_ID,
      E2E_ALT_PASSWORD,
    ).expect(404);

    const weak = await adminResetPassword(
      e2eServer(),
      admin.token,
      player.userId,
      E2E_WEAK_PASSWORD_SAMPLE,
    ).expect(422);
    expect(weak.body.code).toBe('WEAK_PASSWORD');
  });
});