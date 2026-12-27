import { UserStatus } from '@prisma/client';
import type { AppConfigService } from '@/config/app-config.service';
import type { RegisterDto } from '@/modules/auth/dto/register.dto';
import { AuthService } from '@/modules/auth/services/auth.service';
import { NEW_USER_EMAIL, USER_EMAIL } from '../mocks/auth-fixtures';


const meta = {
  requestId: 'req-1',
  ipHash: 'ip-hash',
  userAgent: 'jest',
};

const registerDto = {
  email: NEW_USER_EMAIL,
  password: 'frase-segura-2026',
} as RegisterDto;

function buildAuthService(options?: { devTokens?: boolean }) {
  const registerAccount = {
    register: jest.fn().mockResolvedValue({ message: 'Registrado.' }),
  };
  const users = {
    findByEmail: jest.fn(),
  };
  const verification = {
    issue: jest.fn().mockResolvedValue('reset-token'),
  };
  const events = { record: jest.fn().mockResolvedValue(undefined) };
  const mailer = {
    sendPasswordResetEmail: jest.fn().mockResolvedValue(undefined),
  };
  const config = {
    env: { AUTH_DEV_EXPOSE_TOKENS: options?.devTokens ?? false },
    isProduction: false,
  } as unknown as AppConfigService;

  const service = new AuthService(
    users as never,
    {} as never,
    {} as never,
    verification as never,
    events as never,
    mailer as never,
    config,
    { raw: { error: jest.fn() } } as never,
    registerAccount as never,
  );

  return { service, registerAccount, users, verification, mailer };
}

describe('AuthService', () => {
  it('register delega en RegisterAccountService', async () => {
    const { service, registerAccount } = buildAuthService();

    await expect(service.register(registerDto, meta)).resolves.toEqual({
      message: 'Registrado.',
    });
    expect(registerAccount.register).toHaveBeenCalledWith(registerDto, meta);
  });

  it('forgotPassword devuelve token de desarrollo cuando está habilitado', async () => {
    const { service, users } = buildAuthService({ devTokens: true });
    users.findByEmail.mockResolvedValue({
      id: 'u-1',
      status: UserStatus.active,
    });

    const result = await service.forgotPassword(USER_EMAIL, meta);

    expect(result.message).toMatch(/Si existe una cuenta/);
    expect(result.dev).toEqual({ resetToken: 'reset-token' });
  });
});