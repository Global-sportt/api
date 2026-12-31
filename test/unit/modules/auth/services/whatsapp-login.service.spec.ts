import { AuthEventType, UserStatus } from '@prisma/client';
import type { AppConfigService } from '@/config/app-config.service';
import { WhatsAppLoginService } from '@/modules/auth/services/whatsapp-login.service';
import { USER_ID } from '../mocks/auth-fixtures';

const PHONE = '3001234567';
const CANONICAL_PHONE = '573001234567';
const CODE = '123456';
const META = {
  requestId: 'req-1',
  ipHash: 'ip-hash',
  userAgent: 'jest',
};

function activeUser(overrides: Record<string, unknown> = {}) {
  return {
    id: USER_ID,
    status: UserStatus.active,
    emailVerifiedAt: new Date(),
    ...overrides,
  };
}

function buildService(options?: {
  devTokens?: boolean;
  maxAttempts?: number;
  whatsappFails?: boolean;
}) {
  interface PrismaDouble {
    phoneLoginCode: {
      findFirst: jest.Mock;
      create: jest.Mock;
      update: jest.Mock;
      updateMany: jest.Mock;
    };
    $transaction: jest.Mock;
  }

  const record = {
    id: 'code-1',
    phone: CANONICAL_PHONE,
    codeHash: `hash:${CODE}`,
    attempts: 0,
    expiresAt: new Date(Date.now() + 60_000),
    consumedAt: null,
    createdAt: new Date(),
  };

  const prisma: PrismaDouble = {
    phoneLoginCode: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: record.id }),
      update: jest.fn().mockResolvedValue(record),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    $transaction: jest.fn(
      async (run: (tx: PrismaDouble) => unknown): Promise<unknown> =>
        run(prisma),
    ),
  };
  const users = {
    findByPhone: jest.fn().mockResolvedValue(activeUser()),
    touchLastLogin: jest.fn().mockResolvedValue(undefined),
  };
  const sessions = {
    createSession: jest.fn().mockResolvedValue({ accessToken: 'access' }),
  };
  const passwords = {
    hash: jest.fn(async (code: string) => `hash:${code}`),
    verify: jest.fn(async (hash: string, code: string) => hash === `hash:${code}`),
  };
  const events = { record: jest.fn().mockResolvedValue(undefined) };
  const whatsapp = {
    sendLoginCode: options?.whatsappFails
      ? jest.fn().mockRejectedValue(new Error('whatsapp caido'))
      : jest.fn().mockResolvedValue(undefined),
  };
  const config = {
    whatsappCodeTtlMs: 15 * 60 * 1000,
    env: {
      WHATSAPP_CODE_MAX_ATTEMPTS: options?.maxAttempts ?? 5,
      AUTH_DEV_EXPOSE_TOKENS: options?.devTokens ?? true,
    },
    isProduction: false,
  } as unknown as AppConfigService;

  const service = new WhatsAppLoginService(
    prisma as never,
    users as never,
    sessions as never,
    passwords as never,
    events as never,
    whatsapp as never,
    config,
  );

  return { service, prisma, users, sessions, passwords, events, whatsapp, record };
}

describe('WhatsAppLoginService.requestCode', () => {
  it('responde igual para un celular sin cuenta y no envía ni guarda nada', async () => {
    const { service, prisma, users, whatsapp, events } = buildService();
    users.findByPhone.mockResolvedValue(null);

    const result = await service.requestCode(PHONE, META);

    expect(result.message).toMatch(/Si el celular tiene una cuenta activa/);
    expect(result.dev).toBeUndefined();
    expect(prisma.phoneLoginCode.create).not.toHaveBeenCalled();
    expect(whatsapp.sendLoginCode).not.toHaveBeenCalled();
    expect(events.record).not.toHaveBeenCalled();
  });

  it('crea el código con vigencia de 15 minutos, lo envía y lo audita', async () => {
    const { service, prisma, whatsapp, events } = buildService();
    const before = Date.now();

    const result = await service.requestCode(`+57 (300) 123-4567`, META);

    const created = prisma.phoneLoginCode.create.mock.calls[0][0];
    expect(created.data.phone).toBe(CANONICAL_PHONE);
    expect(created.data.codeHash).toMatch(/^hash:\d{6}$/);
    const ttl = created.data.expiresAt.getTime() - before;
    expect(ttl).toBeGreaterThanOrEqual(15 * 60 * 1000 - 1000);
    expect(ttl).toBeLessThanOrEqual(15 * 60 * 1000 + 1000);
    // Un código nuevo invalida los anteriores del mismo celular.
    expect(prisma.phoneLoginCode.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { phone: CANONICAL_PHONE, consumedAt: null } }),
    );
    expect(result.dev?.code).toMatch(/^\d{6}$/);
    expect(whatsapp.sendLoginCode).toHaveBeenCalledWith(
      CANONICAL_PHONE,
      result.dev?.code,
    );
    expect(events.record).toHaveBeenCalledWith(
      expect.objectContaining({
        type: AuthEventType.phone_code_requested,
        userId: USER_ID,
        identifier: CANONICAL_PHONE,
      }),
    );
  });

  it('no expone el código cuando AUTH_DEV_EXPOSE_TOKENS está apagado', async () => {
    const { service } = buildService({ devTokens: false });

    const result = await service.requestCode(PHONE, META);

    expect(result.dev).toBeUndefined();
    expect(result.message).not.toMatch(/\d{6}/);
  });

  it('no reenvía si el código vigente se creó hace menos de un minuto', async () => {
    const { service, prisma, whatsapp } = buildService();
    prisma.phoneLoginCode.findFirst.mockResolvedValue({
      createdAt: new Date(),
    });

    const result = await service.requestCode(PHONE, META);

    expect(result.message).toMatch(/Si el celular tiene una cuenta activa/);
    expect(prisma.phoneLoginCode.create).not.toHaveBeenCalled();
    expect(whatsapp.sendLoginCode).not.toHaveBeenCalled();
  });

  it('invalida el código si el envío por WhatsApp falla', async () => {
    const { service, prisma } = buildService({ whatsappFails: true });

    await expect(service.requestCode(PHONE, META)).rejects.toThrow('whatsapp caido');

    expect(prisma.phoneLoginCode.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { id: 'code-1', consumedAt: null },
      }),
    );
  });

  it('rechaza con 400 un número que no es celular colombiano', async () => {
    const { service, prisma } = buildService();

    await expect(service.requestCode('1012345678', META)).rejects.toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
    });
    expect(prisma.phoneLoginCode.findFirst).not.toHaveBeenCalled();
  });
});

describe('WhatsAppLoginService.loginWithCode', () => {
  it('valida el código vigente y abre la sesión del cliente que la pide', async () => {
    const { service, prisma, sessions, users, events, record } = buildService();
    prisma.phoneLoginCode.findFirst.mockResolvedValue(record);

    const result = await service.loginWithCode(PHONE, CODE, META, 'mobile');

    expect(result).toEqual({ accessToken: 'access' });
    expect(prisma.phoneLoginCode.updateMany).toHaveBeenCalledWith({
      where: { id: record.id, consumedAt: null },
      data: { consumedAt: expect.any(Date) },
    });
    const user = await users.findByPhone.mock.results[0].value;
    expect(sessions.createSession).toHaveBeenCalledWith(user, META, 'mobile');
    expect(users.touchLastLogin).toHaveBeenCalledWith(USER_ID);
    expect(events.record).toHaveBeenCalledWith(
      expect.objectContaining({
        type: AuthEventType.phone_login_succeeded,
        userId: USER_ID,
        identifier: CANONICAL_PHONE,
      }),
    );
  });

  it('rechaza con 401 un código incorrecto, suma el intento y lo audita', async () => {
    const { service, prisma, sessions, events, record } = buildService();
    prisma.phoneLoginCode.findFirst.mockResolvedValue(record);

    await expect(
      service.loginWithCode(PHONE, '000000', META),
    ).rejects.toMatchObject({ status: 401, code: 'WHATSAPP_CODE_INVALID' });

    expect(prisma.phoneLoginCode.update).toHaveBeenCalledWith({
      where: { id: record.id },
      data: { attempts: { increment: 1 } },
    });
    expect(sessions.createSession).not.toHaveBeenCalled();
    expect(events.record).toHaveBeenCalledWith(
      expect.objectContaining({
        type: AuthEventType.phone_login_failed,
        metadata: { reason: 'invalid_code' },
      }),
    );
  });

  it('rechaza sin código vigente o con los intentos agotados', async () => {
    const sinCodigo = buildService();
    await expect(
      sinCodigo.service.loginWithCode(PHONE, CODE, META),
    ).rejects.toMatchObject({ status: 401, code: 'WHATSAPP_CODE_INVALID' });
    expect(sinCodigo.passwords.verify).not.toHaveBeenCalled();

    const agotado = buildService({ maxAttempts: 5 });
    agotado.prisma.phoneLoginCode.findFirst.mockResolvedValue({
      ...agotado.record,
      attempts: 5,
    });
    await expect(
      agotado.service.loginWithCode(PHONE, CODE, META),
    ).rejects.toMatchObject({ status: 401, code: 'WHATSAPP_CODE_INVALID' });
    expect(agotado.passwords.verify).not.toHaveBeenCalled();
    expect(agotado.events.record).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: { reason: 'no_active_code' },
      }),
    );
  });

  it('rechaza el código ya consumido por otra petición', async () => {
    const { service, prisma, sessions, record } = buildService();
    prisma.phoneLoginCode.findFirst.mockResolvedValue(record);
    prisma.phoneLoginCode.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      service.loginWithCode(PHONE, CODE, META),
    ).rejects.toMatchObject({ status: 401, code: 'WHATSAPP_CODE_INVALID' });
    expect(sessions.createSession).not.toHaveBeenCalled();
  });

  it('rechaza una cuenta inactiva o sin correo verificado', async () => {
    const inactive = buildService();
    inactive.prisma.phoneLoginCode.findFirst.mockResolvedValue(inactive.record);
    inactive.users.findByPhone.mockResolvedValue({
      ...activeUser(),
      status: UserStatus.suspended,
    });
    await expect(
      inactive.service.loginWithCode(PHONE, CODE, META),
    ).rejects.toMatchObject({ status: 403, code: 'ACCOUNT_SUSPENDED' });
    expect(inactive.sessions.createSession).not.toHaveBeenCalled();

    const unverified = buildService();
    unverified.prisma.phoneLoginCode.findFirst.mockResolvedValue(
      unverified.record,
    );
    unverified.users.findByPhone.mockResolvedValue(
      activeUser({ emailVerifiedAt: null }),
    );
    await expect(
      unverified.service.loginWithCode(PHONE, CODE, META),
    ).rejects.toMatchObject({ status: 403, code: 'EMAIL_NOT_VERIFIED' });
    expect(unverified.events.record).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: { reason: 'email_not_verified' },
      }),
    );
  });

  it('rechaza con 400 un número que no es celular colombiano', async () => {
    const { service } = buildService();

    await expect(
      service.loginWithCode('1012345678', CODE, META),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
  });
});

