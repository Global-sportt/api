import { AuthEventType } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { AdminUsersService } from '@/modules/auth/services/admin-users.service';
import { FIRST_NAME, USER_EMAIL } from '../mocks/auth-fixtures';


describe('AdminUsersService', () => {
  const users = {
    listDirectory: jest.fn(),
    findById: jest.fn(),
    setPassword: jest.fn(),
  };
  const passwords = { assertPolicy: jest.fn(), hash: jest.fn() };
  const sessions = { revokeAllForUser: jest.fn() };
  const events = { record: jest.fn() };
  const service = new AdminUsersService(
    users as never,
    passwords as never,
    sessions as never,
    events as never,
  );

  beforeEach(() => {
    jest.resetAllMocks();
  });

  it('lista el directorio sin revisar el actor', async () => {
    users.listDirectory.mockResolvedValue([]);

    await service.list();

    expect(users.listDirectory).toHaveBeenCalled();
  });

  it('cambia la contraseña, revoca sesiones y registra el evento', async () => {
    users.findById.mockResolvedValue({
      id: 'target',
      email: USER_EMAIL,
      status: 'active',
      profile: { displayName: FIRST_NAME },
    });
    passwords.hash.mockResolvedValue('hash');
    sessions.revokeAllForUser.mockResolvedValue(2);

    const result = await service.setPassword(
      'master',
      'target',
      'frase-segura-2026',
      { requestId: 'req-1' },
    );

    expect(passwords.assertPolicy).toHaveBeenCalledWith('frase-segura-2026', {
      email: USER_EMAIL,
      displayName: FIRST_NAME,
    });
    expect(users.setPassword).toHaveBeenCalledWith('target', 'hash');
    expect(sessions.revokeAllForUser).toHaveBeenCalledWith(
      'target',
      undefined,
      'admin_password_reset',
    );
    expect(events.record).toHaveBeenCalledWith(
      expect.objectContaining({
        type: AuthEventType.password_changed,
        userId: 'target',
        metadata: expect.objectContaining({
          adminReset: true,
          actorUserId: 'master',
          revokedSessions: 2,
        }),
      }),
    );
    expect(result.message).toContain('Contraseña actualizada');
  });

  it('rechaza usuarios eliminados o ausentes', async () => {
    users.findById.mockResolvedValue(null);

    await expect(
      service.setPassword('master', 'target', 'frase-segura-2026', {
        requestId: 'req-1',
      }),
    ).rejects.toBeInstanceOf(AppError);

    await expect(
      service.setPassword('master', 'target', 'frase-segura-2026', {
        requestId: 'req-1',
      }),
    ).rejects.toMatchObject({ code: 'USER_NOT_FOUND' });
  });
});