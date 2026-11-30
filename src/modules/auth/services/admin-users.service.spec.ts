import { AuthEventType } from '@prisma/client';
import { AppError } from '../../../common/errors/app-error';
import { AdminUsersService } from './admin-users.service';

describe('AdminUsersService', () => {
  const permissions = { resolve: jest.fn() };
  const users = {
    listDirectory: jest.fn(),
    findById: jest.fn(),
    setPassword: jest.fn(),
  };
  const passwords = { assertPolicy: jest.fn(), hash: jest.fn() };
  const sessions = { revokeAllForUser: jest.fn() };
  const events = { record: jest.fn() };
  const service = new AdminUsersService(
    permissions as never,
    users as never,
    passwords as never,
    sessions as never,
    events as never,
  );

  beforeEach(() => {
    jest.resetAllMocks();
  });

  it('rechaza el listado si la cuenta no es maestro', async () => {
    permissions.resolve.mockResolvedValue({ isPlatformAdmin: false });

    await expect(service.list('user-1')).rejects.toBeInstanceOf(AppError);
    await expect(service.list('user-1')).rejects.toMatchObject({
      code: 'PLATFORM_ADMIN_REQUIRED',
    });
    expect(users.listDirectory).not.toHaveBeenCalled();
  });

  it('cambia la contraseña y cierra las sesiones solo si es maestro', async () => {
    permissions.resolve.mockResolvedValue({ isPlatformAdmin: true });
    users.findById.mockResolvedValue({
      id: 'target',
      email: 'ana@example.com',
      status: 'active',
      profile: { displayName: 'Ana' },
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
      email: 'ana@example.com',
      displayName: 'Ana',
    });
    expect(users.setPassword).toHaveBeenCalledWith('target', 'hash');
    expect(sessions.revokeAllForUser).toHaveBeenCalledWith('target');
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
});
