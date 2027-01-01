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
    profile: { phone: PHONE },
    ...overrides,
  };
}

/** Deja terminar el trabajo en segundo plano que lanza `requestCode`. */
async function flushBackground(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

function buildService(options?: {
  devTokens?: boolean;
  maxAttempts?: number;
  whatsappFails?: boolean;
  codesInWindow?: number;
  phoneFailures?: number;
}) {
  const record = {
    id: 'code-1',
    phone: CANONICAL_PHONE,
    userId: USER_ID as string | null,
    codeHash: `hash:${CODE}`,
    attempts: 0,
    expiresAt: new Date(Date.now() + 60_000),
    consumedAt: null as Date | null,
    createdAt: new Date(),
  };

  const newCodeDelegate = () => ({
    findFirst: jest.fn().mockResolvedValue(null),
    count: jest.fn().mockResolvedValue(options?.codesInWindow ?? 0),
    create: jest.fn().mockResolvedValue({ id: record.id }),
    update: jest.fn().mockResolvedValue(record),
    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
  });
  const phoneLoginCode = newCodeDelegate();
  const txPhoneLoginCode = newCodeDelegate();
  const tx = {
    // El doble solo acepta el bloqueo por celular: si el servicio ejecutara
    // otra sentencia (p. ej. `SELECT 1`) la prueba falla.
    $executeRaw: jest.fn(
      async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const sql = strings.join('?');
        if (!sql.includes('pg_advisory_xact_lock(hashtext(')) {
          throw new Error(`$executeRaw fuera de contrato: ${sql}`);
        }
        if (values[0] !== CANONICAL_PHONE) {
          throw new Error('pg_advisory_xact_lock sin el celular canónico');
        }
        return 0;
      },
    ),
    phoneLoginCode: txPhoneLoginCode,
  };
  const prisma = {
    phoneLoginCode,
    authEvent: {
      count: jest.fn().mockResolvedValue(options?.phoneFailures ?? 0),
    },
    $transaction: jest.fn(
      async (run: (client: typeof tx) => unknown): Promise<unknown> => run(tx),
    ),
  };
  const users = {
    findByPhone: jest.fn().mockResolvedValue(activeUser()),
    findById: jest.fn().mockResolvedValue(activeUser()),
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
  const logger = { raw: { error: jest.fn() } };
  const config = {
    whatsappCodeTtlMs: 15 * 60 * 1000,
    env: {
      WHATSAPP_CODE_MAX_ATTEMPTS: options?.maxAttempts ?? 5,
      AUTH_DEV_EXPOSE_TOKENS: options?.devTokens ?? true,
      PII_HASH_SECRET: 'secret-de-prueba-para-hash',
      WHATSAPP_PHONE_CODE_MAX: 5,
      WHATSAPP_PHONE_CODE_WINDOW_MINUTES: 60,
      WHATSAPP_PHONE_FAILURE_MAX: 10,
      WHATSAPP_PHONE_FAILURE_WINDOW_MINUTES: 15,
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
    logger as never,
  );

  return {
    service,
    prisma,
    tx,
    users,
    sessions,
    passwords,
    events,
    whatsapp,
    logger,
    record,
  };
}

describe('WhatsAppLoginService.requestCode', () => {
  it('responde igual para un celular sin cuenta y no guarda ni envía nada', async () => {
    const { service, tx, users, whatsapp, events } = buildService();
    users.findByPhone.mockResolvedValue(null);

    const result = await service.requestCode(PHONE, META);
    await flushBackground();

    expect(result.message).toMatch(/Si el celular tiene una cuenta activa/);
    // Misma forma de respuesta para cualquier celular, con o sin cuenta.
    expect(result.dev?.code).toMatch(/^\d{6}$/);
    expect(tx.phoneLoginCode.create).not.toHaveBeenCalled();
    expect(whatsapp.sendLoginCode).not.toHaveBeenCalled();
    expect(events.record).not.toHaveBeenCalled();
  });

  it('responde antes de enviar el mensaje', async () => {
    const { service, whatsapp } = buildService();
    let release: () => void = () => undefined;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    whatsapp.sendLoginCode.mockReturnValue(pending);

    const result = await service.requestCode(PHONE, META);
    await flushBackground();

    // La respuesta ya salió aunque el envío siga en curso.
    expect(result.message).toMatch(/Si el celular tiene una cuenta activa/);
    expect(whatsapp.sendLoginCode).toHaveBeenCalledWith(
      CANONICAL_PHONE,
      result.dev?.code,
    );
    release();
    await flushBackground();
  });

  it('crea el código ligado a la cuenta, lo envía y lo audita', async () => {
    const { service, tx, whatsapp, events } = buildService();
    const before = Date.now();

    const result = await service.requestCode('+57 (300) 123-4567', META);
    await flushBackground();

    const created = tx.phoneLoginCode.create.mock.calls[0][0];
    expect(created.data.phone).toBe(CANONICAL_PHONE);
    expect(created.data.userId).toBe(USER_ID);
    expect(created.data.codeHash).toBe(`hash:${result.dev?.code}`);
    const ttl = created.data.expiresAt.getTime() - before;
    expect(ttl).toBeGreaterThanOrEqual(15 * 60 * 1000 - 1000);
    expect(ttl).toBeLessThanOrEqual(15 * 60 * 1000 + 1000 + 1000);
    // Un código nuevo invalida los anteriores del mismo celular.
    expect(tx.phoneLoginCode.updateMany).toHaveBeenCalledWith({
      where: { phone: CANONICAL_PHONE, consumedAt: null },
      data: { consumedAt: expect.any(Date) },
    });
    // La emisión se serializa por celular con un bloqueo real.
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    const [lockStrings, lockPhone] = tx.$executeRaw.mock.calls[0] as unknown as [
      TemplateStringsArray,
      string,
    ];
    expect(lockStrings.join('?')).toContain('pg_advisory_xact_lock(hashtext(');
    expect(lockPhone).toBe(CANONICAL_PHONE);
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
    await flushBackground();

    expect(result.dev).toBeUndefined();
    expect(result.message).not.toMatch(/\d{6}/);
  });

  it('no reenvía si el código vigente se creó hace menos de un minuto', async () => {
    const { service, tx, whatsapp } = buildService();
    tx.phoneLoginCode.findFirst.mockResolvedValue({
      createdAt: new Date(),
    });

    const result = await service.requestCode(PHONE, META);
    await flushBackground();

    expect(result.message).toMatch(/Si el celular tiene una cuenta activa/);
    expect(tx.phoneLoginCode.create).not.toHaveBeenCalled();
    expect(whatsapp.sendLoginCode).not.toHaveBeenCalled();
  });

  it('respeta el tope de códigos emitidos por celular en la ventana', async () => {
    const { service, tx, whatsapp } = buildService({ codesInWindow: 5 });

    await service.requestCode(PHONE, META);
    await flushBackground();

    expect(tx.phoneLoginCode.create).not.toHaveBeenCalled();
    expect(whatsapp.sendLoginCode).not.toHaveBeenCalled();
  });

  it('invalida el código si el envío falla y registra el error', async () => {
    const { service, prisma, whatsapp, events, logger } = buildService({
      whatsappFails: true,
    });

    await expect(service.requestCode(PHONE, META)).resolves.toMatchObject({
      message: expect.stringMatching(/Si el celular tiene una cuenta activa/),
    });
    await flushBackground();

    expect(whatsapp.sendLoginCode).toHaveBeenCalledTimes(1);
    expect(prisma.phoneLoginCode.updateMany).toHaveBeenLastCalledWith({
      where: { id: 'code-1', consumedAt: null },
      data: { consumedAt: expect.any(Date) },
    });
    expect(events.record).not.toHaveBeenCalled();
    expect(logger.raw.error).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'whatsapp_login_delivery_failed',
        to: '****4567',
      }),
      'whatsapp_login_delivery_failed',
    );
  });

  it('rechaza con 400 un número que no es celular colombiano', async () => {
    const { service, prisma, tx } = buildService();

    await expect(service.requestCode('1012345678', META)).rejects.toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
    });
    expect(prisma.phoneLoginCode.findFirst).not.toHaveBeenCalled();
    expect(tx.phoneLoginCode.findFirst).not.toHaveBeenCalled();
  });
});

describe('WhatsAppLoginService.loginWithCode', () => {
  it('valida el código vigente y abre la sesión de la cuenta ligada al código', async () => {
    const { service, prisma, sessions, users, events, record, tx } = buildService();
    prisma.phoneLoginCode.findFirst.mockResolvedValue(record);

    const result = await service.loginWithCode(PHONE, CODE, META, 'mobile');

    expect(result).toEqual({ accessToken: 'access' });
    // Solo el delegado transaccional escribe el consumo del código.
    expect(prisma.phoneLoginCode.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.phoneLoginCode.updateMany).toHaveBeenNthCalledWith(1, {
      where: {
        id: record.id,
        consumedAt: null,
        expiresAt: { gt: expect.any(Date) },
        attempts: { lt: 5 },
      },
      data: { attempts: { increment: 1 } },
    });
    expect(tx.phoneLoginCode.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.phoneLoginCode.updateMany).toHaveBeenCalledWith({
      where: { id: record.id, consumedAt: null },
      data: { consumedAt: expect.any(Date) },
    });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(users.findById).toHaveBeenCalledWith(USER_ID);
    const user = await users.findById.mock.results[0].value;
    // El consumo, la sesión y el último acceso comparten el cliente transaccional.
    expect(sessions.createSession).toHaveBeenCalledWith(user, META, 'mobile', tx);
    expect(users.touchLastLogin).toHaveBeenCalledWith(USER_ID, tx);
    expect(events.record).toHaveBeenCalledWith(
      expect.objectContaining({
        type: AuthEventType.phone_login_succeeded,
        userId: USER_ID,
        identifier: CANONICAL_PHONE,
      }),
    );
  });

  it('propaga el fallo al crear la sesión sin registrar el acceso', async () => {
    const { service, prisma, tx, sessions, users, events, record } =
      buildService();
    prisma.phoneLoginCode.findFirst.mockResolvedValue(record);
    sessions.createSession.mockRejectedValueOnce(new Error('sin base'));

    await expect(
      service.loginWithCode(PHONE, CODE, META),
    ).rejects.toThrow('sin base');

    expect(users.touchLastLogin).not.toHaveBeenCalled();
    expect(tx.phoneLoginCode.updateMany).toHaveBeenCalledWith({
      where: { id: record.id, consumedAt: null },
      data: { consumedAt: expect.any(Date) },
    });
    expect(prisma.phoneLoginCode.updateMany).toHaveBeenNthCalledWith(2, {
      where: { id: record.id, consumedAt: null, attempts: { gt: 0 } },
      data: { attempts: { decrement: 1 } },
    });
    expect(events.record).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: AuthEventType.phone_login_succeeded }),
    );
  });

  it('devuelve el intento reservado si falla la sesión en el quinto intento y permite reintentar', async () => {
    const { service, prisma, tx, sessions, record } = buildService();
    record.attempts = 4;
    prisma.phoneLoginCode.findFirst.mockResolvedValue(record);
    prisma.phoneLoginCode.updateMany.mockImplementation(
      async ({
        data,
      }: {
        data: { attempts?: { increment?: number; decrement?: number } };
      }) => {
        if (data.attempts?.increment) {
          if (record.attempts >= 5) return { count: 0 };
          record.attempts += data.attempts.increment;
          return { count: 1 };
        }
        if (data.attempts?.decrement) {
          if (record.attempts <= 0) return { count: 0 };
          record.attempts -= data.attempts.decrement;
          return { count: 1 };
        }
        return { count: 1 };
      },
    );
    let stagedConsumedAt: Date | null = null;
    tx.phoneLoginCode.updateMany.mockImplementation(
      async ({ data }: { data: { consumedAt?: Date } }) => {
        stagedConsumedAt = data.consumedAt ?? null;
        return { count: 1 };
      },
    );
    prisma.$transaction.mockImplementation(
      async (run: (client: typeof tx) => unknown) => {
        const previous = record.consumedAt;
        stagedConsumedAt = null;
        try {
          const result = await run(tx);
          record.consumedAt = stagedConsumedAt ?? previous;
          return result;
        } catch (error) {
          record.consumedAt = previous;
          throw error;
        }
      },
    );
    sessions.createSession.mockRejectedValueOnce(new Error('sin base'));

    await expect(
      service.loginWithCode(PHONE, CODE, META),
    ).rejects.toThrow('sin base');

    expect(record.attempts).toBe(4);
    expect(record.consumedAt).toBeNull();
    expect(prisma.phoneLoginCode.updateMany).toHaveBeenLastCalledWith({
      where: { id: record.id, consumedAt: null, attempts: { gt: 0 } },
      data: { attempts: { decrement: 1 } },
    });

    await expect(
      service.loginWithCode(PHONE, CODE, META),
    ).resolves.toEqual({ accessToken: 'access' });
    expect(record.attempts).toBe(5);
    expect(record.consumedAt).toBeInstanceOf(Date);
  });

  it('rechaza con 401 un código incorrecto, sin consumirlo y auditando el fallo', async () => {
    const { service, prisma, tx, sessions, events, record } = buildService();
    prisma.phoneLoginCode.findFirst.mockResolvedValue(record);

    await expect(
      service.loginWithCode(PHONE, '000000', META),
    ).rejects.toMatchObject({ status: 401, code: 'WHATSAPP_CODE_INVALID' });

    // El intento ya quedó reservado con el incremento condicional; no hay consumo.
    expect(prisma.phoneLoginCode.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.phoneLoginCode.updateMany).not.toHaveBeenCalled();
    expect(prisma.phoneLoginCode.update).not.toHaveBeenCalled();
    expect(sessions.createSession).not.toHaveBeenCalled();
    expect(events.record).toHaveBeenCalledWith(
      expect.objectContaining({
        type: AuthEventType.phone_login_failed,
        metadata: { reason: 'invalid_code' },
      }),
    );
  });

  it('rechaza sin código vigente o cuando el intento no se pudo reservar', async () => {
    const sinCodigo = buildService();
    await expect(
      sinCodigo.service.loginWithCode(PHONE, CODE, META),
    ).rejects.toMatchObject({ status: 401, code: 'WHATSAPP_CODE_INVALID' });
    expect(sinCodigo.passwords.verify).not.toHaveBeenCalled();

    const agotado = buildService({ maxAttempts: 5 });
    agotado.prisma.phoneLoginCode.findFirst.mockResolvedValue(agotado.record);
    agotado.prisma.phoneLoginCode.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      agotado.service.loginWithCode(PHONE, CODE, META),
    ).rejects.toMatchObject({ status: 401, code: 'WHATSAPP_CODE_INVALID' });
    expect(agotado.passwords.verify).not.toHaveBeenCalled();
    expect(agotado.events.record).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: { reason: 'attempts_exhausted' },
      }),
    );
  });

  it('rechaza el código ya consumido por otra petición', async () => {
    const { service, prisma, tx, sessions, record } = buildService();
    prisma.phoneLoginCode.findFirst.mockResolvedValue(record);
    tx.phoneLoginCode.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(
      service.loginWithCode(PHONE, CODE, META),
    ).rejects.toMatchObject({ status: 401, code: 'WHATSAPP_CODE_INVALID' });
    expect(sessions.createSession).not.toHaveBeenCalled();
    // La carrera la ganó otra petición: no se devuelve la reserva del intento.
    expect(prisma.phoneLoginCode.updateMany).toHaveBeenCalledTimes(1);
  });

  it('bloquea el celular tras demasiados fallos en la ventana', async () => {
    const { service, prisma } = buildService({ phoneFailures: 10 });

    await expect(
      service.loginWithCode(PHONE, CODE, META),
    ).rejects.toMatchObject({
      status: 429,
      code: 'WHATSAPP_PHONE_BLOCKED',
    });
    expect(prisma.authEvent.count).toHaveBeenCalledWith({
      where: {
        identifierHash: expect.any(String),
        type: AuthEventType.phone_login_failed,
        createdAt: { gte: expect.any(Date) },
      },
    });
    expect(prisma.phoneLoginCode.findFirst).not.toHaveBeenCalled();
    expect(prisma.phoneLoginCode.updateMany).not.toHaveBeenCalled();
  });

  it('rechaza un código sin cuenta vinculada o cuya cuenta cambió de estado', async () => {
    const sinCuenta = buildService();
    sinCuenta.prisma.phoneLoginCode.findFirst.mockResolvedValue({
      ...sinCuenta.record,
      userId: null,
    });
    await expect(
      sinCuenta.service.loginWithCode(PHONE, CODE, META),
    ).rejects.toMatchObject({ status: 401, code: 'WHATSAPP_CODE_INVALID' });
    expect(sinCuenta.users.findById).not.toHaveBeenCalled();
    // La cuenta se valida antes de abrir la transacción: no se consume el código.
    expect(sinCuenta.prisma.$transaction).not.toHaveBeenCalled();
    expect(sinCuenta.sessions.createSession).not.toHaveBeenCalled();

    const borrada = buildService();
    borrada.prisma.phoneLoginCode.findFirst.mockResolvedValue(borrada.record);
    borrada.users.findById.mockResolvedValue(null);
    await expect(
      borrada.service.loginWithCode(PHONE, CODE, META),
    ).rejects.toMatchObject({ status: 401, code: 'WHATSAPP_CODE_INVALID' });

    const inactive = buildService();
    inactive.prisma.phoneLoginCode.findFirst.mockResolvedValue(inactive.record);
    inactive.users.findById.mockResolvedValue({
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
    unverified.users.findById.mockResolvedValue(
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

  it('rechaza el código si el perfil cambió o borró el celular', async () => {
    const cambiado = buildService();
    cambiado.prisma.phoneLoginCode.findFirst.mockResolvedValue(cambiado.record);
    cambiado.users.findById.mockResolvedValue(
      activeUser({ profile: { phone: '3112223344' } }),
    );
    await expect(
      cambiado.service.loginWithCode(PHONE, CODE, META),
    ).rejects.toMatchObject({ status: 401, code: 'WHATSAPP_CODE_INVALID' });
    expect(cambiado.sessions.createSession).not.toHaveBeenCalled();
    expect(cambiado.events.record).toHaveBeenCalledWith(
      expect.objectContaining({
        type: AuthEventType.phone_login_failed,
        metadata: { reason: 'phone_changed' },
      }),
    );

    const borrado = buildService();
    borrado.prisma.phoneLoginCode.findFirst.mockResolvedValue(borrado.record);
    borrado.users.findById.mockResolvedValue(
      activeUser({ profile: { phone: null } }),
    );
    await expect(
      borrado.service.loginWithCode(PHONE, CODE, META),
    ).rejects.toMatchObject({ status: 401, code: 'WHATSAPP_CODE_INVALID' });
    expect(borrado.sessions.createSession).not.toHaveBeenCalled();
  });

  it('compara el celular del perfil en formato canónico', async () => {
    const { service, prisma, sessions, users, record } = buildService();
    prisma.phoneLoginCode.findFirst.mockResolvedValue(record);
    users.findById.mockResolvedValue(
      activeUser({ profile: { phone: '+57 (300) 123-4567' } }),
    );

    await expect(
      service.loginWithCode(PHONE, CODE, META),
    ).resolves.toEqual({ accessToken: 'access' });
    expect(sessions.createSession).toHaveBeenCalledTimes(1);
  });

  it('rechaza con 400 un número que no es celular colombiano', async () => {
    const { service } = buildService();

    await expect(
      service.loginWithCode('1012345678', CODE, META),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
  });
});
