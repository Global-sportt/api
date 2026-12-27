import { ProfileSex, Prisma, UserStatus } from '@prisma/client';
import type { AppConfigService } from '@/config/app-config.service';
import type { RegisterDto } from '@/modules/auth/dto/register.dto';
import {
  RegisterAccountService,
} from '@/modules/auth/services/register-account.service';
import { FIRST_NAME, LAST_NAME, NATIONAL_ID, NEW_USER_EMAIL, RESIDENCE_ADDRESS, RESIDENCE_CITY } from '../mocks/auth-fixtures';


const meta = {
  requestId: 'req-1',
  ipHash: 'ip-hash',
  userAgent: 'jest',
};

const registerDto: RegisterDto = {
  email: NEW_USER_EMAIL,
  password: 'frase-segura-2026',
  firstName: FIRST_NAME,
  lastName: LAST_NAME,
  nationalId: NATIONAL_ID,
  residenceAddress: RESIDENCE_ADDRESS,
  residenceCity: RESIDENCE_CITY,
  residenceCountry: 'CO',
  residenceCityCode: '11001',
  birthDate: '1990-05-20',
  sex: ProfileSex.femenino,
};

function buildService(options?: {
  devTokens?: boolean;
  production?: boolean;
}) {
  const users = {
    findByEmail: jest.fn(),
    createLocalUser: jest.fn(),
  };
  const passwords = {
    assertPolicy: jest.fn(),
    hash: jest.fn().mockResolvedValue('hash'),
  };
  const verification = {
    issue: jest.fn().mockResolvedValue('verify-token'),
  };
  const events = { record: jest.fn().mockResolvedValue(undefined) };
  const mailer = {
    sendVerificationEmail: jest.fn().mockResolvedValue(undefined),
  };
  const config = {
    env: { AUTH_DEV_EXPOSE_TOKENS: options?.devTokens ?? false },
    isProduction: options?.production ?? false,
  } as unknown as AppConfigService;

  const service = new RegisterAccountService(
    users as never,
    passwords as never,
    verification as never,
    events as never,
    mailer as never,
    config,
  );

  return {
    service,
    users,
    passwords,
    verification,
    events,
    mailer,
  };
}

describe('RegisterAccountService', () => {
  it('registra un usuario nuevo y envía verificación', async () => {
    const { service, users, events, mailer } = buildService();
    users.findByEmail.mockResolvedValue(null);
    users.createLocalUser.mockResolvedValue({ id: 'u-new', email: registerDto.email });

    const result = await service.register(registerDto, meta);

    expect(result.message).toMatch(/verificación/i);
    expect(result.dev).toBeUndefined();
    expect(users.createLocalUser).toHaveBeenCalled();
    expect(events.record).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'register', userId: 'u-new' }),
    );
    expect(mailer.sendVerificationEmail).toHaveBeenCalledWith(
      NEW_USER_EMAIL,
      'verify-token',
    );
  });

  it('incluye token de desarrollo cuando la configuración lo permite', async () => {
    const { service, users } = buildService({ devTokens: true, production: false });
    users.findByEmail.mockResolvedValue(null);
    users.createLocalUser.mockResolvedValue({ id: 'u-new' });

    const result = await service.register(registerDto, meta);

    expect(result.dev).toEqual({ verificationToken: 'verify-token' });
  });

  it('reemite verificación si el correo ya existe sin verificar', async () => {
    const { service, users, mailer } = buildService();
    users.findByEmail.mockResolvedValue({
      id: 'u-pending',
      status: UserStatus.active,
      emailVerifiedAt: null,
      passwordHash: 'hash',
    });

    const result = await service.register(registerDto, meta);

    expect(result.message).toMatch(/verificación/i);
    expect(mailer.sendVerificationEmail).toHaveBeenCalled();
    expect(users.createLocalUser).not.toHaveBeenCalled();
  });

  it('responde genéricamente si el correo ya está registrado', async () => {
    const { service, users } = buildService();
    users.findByEmail.mockResolvedValue({
      id: 'u-old',
      status: UserStatus.active,
      emailVerifiedAt: new Date(),
      passwordHash: 'hash',
    });

    const result = await service.register(registerDto, meta);

    expect(result.dev).toBeUndefined();
    expect(users.createLocalUser).not.toHaveBeenCalled();
  });

  it('oculta conflicto de cédula con la misma respuesta genérica', async () => {
    const { service, users } = buildService();
    users.findByEmail.mockResolvedValue(null);
    users.createLocalUser.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique', {
        code: 'P2002',
        clientVersion: '6.19.3',
        meta: { target: ['national_id'] },
      }),
    );

    const result = await service.register(registerDto, meta);

    expect(result.message).toMatch(/verificación/i);
    expect(result.dev).toBeUndefined();
  });

  it('propaga errores distintos a unicidad', async () => {
    const { service, users } = buildService();
    users.findByEmail.mockResolvedValue(null);
    users.createLocalUser.mockRejectedValue(new Error('db down'));

    await expect(service.register(registerDto, meta)).rejects.toThrow('db down');
  });
});