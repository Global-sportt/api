import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Public } from '@/common/decorators/public.decorator';
import { AppError } from '@/common/errors/app-error';
import type { AppLogger } from '@/common/logging/app-logger.service';
import { AuthenticatedOnly } from '@/common/authz/authenticated-only.decorator';
import { Authorize } from '@/common/authz/authorize.decorator';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import type {
  AuthorizationService,
  AuthorizedPrincipal,
  PermissionResolver,
} from '@/common/authz/authorization.types';

class BookingController {
  @Authorize('booking', 'read')
  read(): void {}

  @Authorize('booking', 'create')
  create(): void {}

  @Authorize('booking', 'cancel')
  cancel(): void {}
}

class PublicController {
  @Public()
  ping(): void {}
}

class AuthenticatedOnlyController {
  @AuthenticatedOnly()
  me(): void {}
}

class UnprotectedController {
  read(): void {}
}

class MembershipController {
  @Authorize('membership', 'manage')
  update(): void {}
}

const authorizedPrincipal: AuthorizedPrincipal = {
  userId: 'user-1',
  permissions: { 'booking:read': 'establishment' },
  establishmentId: 'E1',
  membershipStatus: 'active',
  isPlatformAdmin: false,
};

const playerPrincipal: AuthorizedPrincipal = {
  userId: 'user_a',
  permissions: {
    'booking:read': 'own',
    'booking:create': 'own',
    'booking:cancel': 'own',
  },
  isPlatformAdmin: false,
};

const platformAdminPrincipal: AuthorizedPrincipal = {
  userId: 'admin-1',
  permissions: {
    'booking:read': 'platform',
    'booking:create': 'platform',
    'booking:cancel': 'platform',
  },
  isPlatformAdmin: true,
};

interface FakeAuthorizationService {
  can: jest.Mock;
  decide?: jest.Mock;
  plan: jest.Mock;
}

interface FakePermissionResolver {
  resolve: jest.Mock;
}

function setup(
  logger?: AppLogger,
): {
  guard: AuthorizationGuard;
  authorization: FakeAuthorizationService;
  permissions: FakePermissionResolver;
} {
  const authorization: FakeAuthorizationService = {
    can: jest.fn(),
    plan: jest.fn(),
  };
  const permissions: FakePermissionResolver = {
    resolve: jest.fn(),
  };

  return {
    guard: new AuthorizationGuard(
      new Reflector(),
      authorization as unknown as AuthorizationService,
      permissions as unknown as PermissionResolver,
      logger,
    ),
    authorization,
    permissions,
  };
}

function createContext(
  handler: () => void,
  controller: new () => unknown,
  request: Record<string, unknown>,
): ExecutionContext {
  return {
    getHandler: () => handler,
    getClass: () => controller,
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => ({}),
      getNext: () => undefined,
    }),
  } as unknown as ExecutionContext;
}

function authenticatedRequest(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: 'req-123',
    originalUrl: '/bookings',
    principal: { userId: 'user-1', sessionId: 'session-1', role: 'player' },
    params: { establishmentId: 'E1', bookingId: 'booking-1' },
    tenant: { establishmentId: 'E1' },
    ...overrides,
  };
}

describe('AuthorizationGuard', () => {
  it('permite cuando el servicio autoriza y adjunta la decisión', async () => {
    const { guard, authorization, permissions } = setup();
    permissions.resolve.mockResolvedValue(authorizedPrincipal);
    authorization.can.mockResolvedValue(true);

    const request = authenticatedRequest({
      authorizationResource: { playerId: 'user-1' },
    });

    await expect(
      guard.canActivate(
        createContext(
          BookingController.prototype.read,
          BookingController,
          request,
        ),
      ),
    ).resolves.toBe(true);

    expect(permissions.resolve).toHaveBeenCalledWith('user-1', 'E1');
    expect(authorization.can).toHaveBeenCalledWith(
      authorizedPrincipal,
      'booking',
      'read',
      expect.objectContaining({
        id: 'booking-1',
        establishmentId: 'E1',
        playerId: 'user-1',
      }),
      'req-123',
    );
    expect(request.authz).toEqual({
      resource: 'booking',
      action: 'read',
      permission: 'booking:read',
      decision: 'allow',
      sensitive: false,
    });
  });

  it('deniega con 403 PERMISSION_DENIED cuando Cerbos devuelve DENY', async () => {
    const { guard, authorization, permissions } = setup();
    permissions.resolve.mockResolvedValue(authorizedPrincipal);
    authorization.can.mockResolvedValue(false);

    const operation = guard.canActivate(
      createContext(
        BookingController.prototype.read,
        BookingController,
        authenticatedRequest(),
      ),
    );

    await expect(operation).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
      status: 403,
    });
    await expect(operation).rejects.toBeInstanceOf(AppError);
    await expect(operation).rejects.toThrow(
      'Tu rol no tiene permiso para realizar esta acción. Si crees que es un error, pide que revisen tus permisos en la sede.',
    );
  });

  it('deniega una ruta privada sin @Authorize (fail closed)', async () => {
    const { guard, authorization, permissions } = setup();

    const operation = guard.canActivate(
      createContext(
        UnprotectedController.prototype.read,
        UnprotectedController,
        authenticatedRequest(),
      ),
    );

    await expect(operation).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
      status: 403,
    });
    await expect(operation).rejects.toThrow(
      'Tu rol no tiene permiso para realizar esta acción. Si crees que es un error, pide que revisen tus permisos en la sede.',
    );
    expect(permissions.resolve).not.toHaveBeenCalled();
    expect(authorization.can).not.toHaveBeenCalled();
  });

  it('omite las rutas públicas sin metadata', async () => {
    const { guard, authorization, permissions } = setup();

    await expect(
      guard.canActivate(
        createContext(
          PublicController.prototype.ping,
          PublicController,
          authenticatedRequest(),
        ),
      ),
    ).resolves.toBe(true);

    expect(permissions.resolve).not.toHaveBeenCalled();
    expect(authorization.can).not.toHaveBeenCalled();
  });

  it('permite una ruta @AuthenticatedOnly con principal sin llamar a Cerbos', async () => {
    const { guard, authorization, permissions } = setup();

    await expect(
      guard.canActivate(
        createContext(
          AuthenticatedOnlyController.prototype.me,
          AuthenticatedOnlyController,
          authenticatedRequest({ tenant: undefined, params: {} }),
        ),
      ),
    ).resolves.toBe(true);

    expect(permissions.resolve).not.toHaveBeenCalled();
    expect(authorization.can).not.toHaveBeenCalled();
  });

  it('exige autenticación en una ruta @AuthenticatedOnly sin principal', async () => {
    const { guard, permissions } = setup();

    const operation = guard.canActivate(
      createContext(
        AuthenticatedOnlyController.prototype.me,
        AuthenticatedOnlyController,
        { id: 'req-123', originalUrl: '/auth/me', params: {} },
      ),
    );

    await expect(operation).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
      status: 401,
    });
    await expect(operation).rejects.toThrow(
      'Se requiere autenticación para acceder a este recurso.',
    );
    expect(permissions.resolve).not.toHaveBeenCalled();
  });

  it('adjunta cerbosCallId/requestId y registra la decisión estructurada', async () => {
    const info = jest.fn();
    const logger = { raw: { info } } as unknown as AppLogger;
    const { guard, authorization, permissions } = setup(logger);
    permissions.resolve.mockResolvedValue(playerPrincipal);
    authorization.decide = jest.fn().mockResolvedValue({
      allowed: true,
      cerbosCallId: 'call-1',
      requestId: 'req-123',
    });

    const request = authenticatedRequest({
      principal: { userId: 'user_a', sessionId: 'session-a' },
      tenant: undefined,
      params: {},
      path: '/bookings',
    });

    await expect(
      guard.canActivate(
        createContext(
          BookingController.prototype.create,
          BookingController,
          request,
        ),
      ),
    ).resolves.toBe(true);

    expect(authorization.decide).toHaveBeenCalledWith(
      playerPrincipal,
      'booking',
      'create',
      { playerId: 'user_a' },
      'req-123',
    );
    expect(request.authz).toEqual({
      resource: 'booking',
      action: 'create',
      permission: 'booking:create',
      decision: 'allow',
      sensitive: false,
      cerbosCallId: 'call-1',
      requestId: 'req-123',
    });
    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'authorization.decision',
        requestId: 'req-123',
        actorId: 'user_a',
        route: '/bookings',
        permission: 'booking:create',
        decision: 'allow',
        cerbosCallId: 'call-1',
        cerbosRequestId: 'req-123',
      }),
      'authorization_decision',
    );
  });

  it('registra y adjunta la correlación también en un DENY', async () => {
    const info = jest.fn();
    const logger = { raw: { info } } as unknown as AppLogger;
    const { guard, authorization, permissions } = setup(logger);
    permissions.resolve.mockResolvedValue(authorizedPrincipal);
    authorization.decide = jest.fn().mockResolvedValue({
      allowed: false,
      cerbosCallId: 'call-deny',
    });

    const request = authenticatedRequest();

    await expect(
      guard.canActivate(
        createContext(
          BookingController.prototype.read,
          BookingController,
          request,
        ),
      ),
    ).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
      status: 403,
    });

    expect(request.authz).toMatchObject({
      decision: 'deny',
      cerbosCallId: 'call-deny',
    });
    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({
        decision: 'deny',
        cerbosCallId: 'call-deny',
      }),
      'authorization_decision',
    );
  });

  it('marca sensitive en la decisión y en el log cuando el permiso es sensible', async () => {
    const info = jest.fn();
    const logger = { raw: { info } } as unknown as AppLogger;
    const { guard, authorization, permissions } = setup(logger);
    const owner: AuthorizedPrincipal = {
      userId: 'owner-1',
      permissions: { 'membership:manage': 'establishment' },
      establishmentId: 'E1',
      membershipStatus: 'active',
      isPlatformAdmin: false,
    };
    permissions.resolve.mockResolvedValue(owner);
    authorization.decide = jest.fn().mockResolvedValue({ allowed: true });

    const request = authenticatedRequest();

    await expect(
      guard.canActivate(
        createContext(
          MembershipController.prototype.update,
          MembershipController,
          request,
        ),
      ),
    ).resolves.toBe(true);

    expect(request.authz).toMatchObject({
      permission: 'membership:manage',
      decision: 'allow',
      sensitive: true,
    });
    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({
        permission: 'membership:manage',
        decision: 'allow',
        sensitive: true,
      }),
      'authorization_decision',
    );
  });

  it('exige autenticación cuando hay metadata pero no principal', async () => {
    const { guard, authorization, permissions } = setup();

    const operation = guard.canActivate(
      createContext(
        BookingController.prototype.read,
        BookingController,
        { params: {}, tenant: { establishmentId: 'E1' } },
      ),
    );

    await expect(operation).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
      status: 401,
    });
    await expect(operation).rejects.toThrow(
      'Se requiere autenticación para acceder a este recurso.',
    );
    expect(permissions.resolve).not.toHaveBeenCalled();
    expect(authorization.can).not.toHaveBeenCalled();
  });

  it('propaga AUTHORIZATION_UNAVAILABLE (503) sin convertirla en allow', async () => {
    const { guard, authorization, permissions } = setup();
    permissions.resolve.mockResolvedValue(authorizedPrincipal);
    authorization.can.mockRejectedValue(
      new AppError(
        503,
        'AUTHORIZATION_UNAVAILABLE',
        'El servicio de autorización no está disponible.',
      ),
    );

    const operation = guard.canActivate(
      createContext(
        BookingController.prototype.read,
        BookingController,
        authenticatedRequest(),
      ),
    );

    await expect(operation).rejects.toMatchObject({
      code: 'AUTHORIZATION_UNAVAILABLE',
      status: 503,
    });
  });

  it('acepta el tenant desde :establishmentId si request.tenant no existe', async () => {
    const { guard, authorization, permissions } = setup();
    permissions.resolve.mockResolvedValue(authorizedPrincipal);
    authorization.can.mockResolvedValue(true);

    const request = authenticatedRequest({ tenant: undefined });

    await expect(
      guard.canActivate(
        createContext(
          BookingController.prototype.read,
          BookingController,
          request,
        ),
      ),
    ).resolves.toBe(true);

    expect(permissions.resolve).toHaveBeenCalledWith('user-1', 'E1');
  });

  it('acepta el tenant desde /establishments/:id si request.tenant no existe', async () => {
    const { guard, authorization, permissions } = setup();
    permissions.resolve.mockResolvedValue(authorizedPrincipal);
    authorization.can.mockResolvedValue(true);

    const request = authenticatedRequest({
      tenant: undefined,
      path: '/establishments/E1/bookings',
      params: { id: 'E1', bookingId: 'booking-1' },
    });

    await expect(
      guard.canActivate(
        createContext(
          BookingController.prototype.read,
          BookingController,
          request,
        ),
      ),
    ).resolves.toBe(true);

    expect(permissions.resolve).toHaveBeenCalledWith('user-1', 'E1');
    expect(authorization.can).toHaveBeenCalledWith(
      authorizedPrincipal,
      'booking',
      'read',
      expect.objectContaining({
        id: 'booking-1',
        establishmentId: 'E1',
      }),
      'req-123',
    );
  });

  it('inyecta playerId en la cancelación propia de /me', async () => {
    const { guard, authorization, permissions } = setup();
    permissions.resolve.mockResolvedValue(playerPrincipal);
    authorization.can.mockResolvedValue(true);

    const request = authenticatedRequest({
      principal: { userId: 'user_a', sessionId: 'session-a' },
      tenant: undefined,
      params: { id: 'booking-1' },
      path: '/me/bookings/booking-1/cancel',
    });

    await expect(
      guard.canActivate(
        createContext(
          BookingController.prototype.cancel,
          BookingController,
          request,
        ),
      ),
    ).resolves.toBe(true);

    expect(authorization.can).toHaveBeenCalledWith(
      playerPrincipal,
      'booking',
      'cancel',
      { id: 'booking-1', playerId: 'user_a' },
      'req-123',
    );
  });

  it('inyecta playerId al crear una reserva propia', async () => {
    const { guard, authorization, permissions } = setup();
    permissions.resolve.mockResolvedValue(playerPrincipal);
    authorization.can.mockResolvedValue(true);

    const request = authenticatedRequest({
      principal: { userId: 'user_a', sessionId: 'session-a' },
      tenant: undefined,
      params: {},
      path: '/bookings',
    });

    await expect(
      guard.canActivate(
        createContext(
          BookingController.prototype.create,
          BookingController,
          request,
        ),
      ),
    ).resolves.toBe(true);

    expect(authorization.can).toHaveBeenCalledWith(
      playerPrincipal,
      'booking',
      'create',
      { playerId: 'user_a' },
      'req-123',
    );
  });

  it('usa el id del platform-admin como playerId en contexto propio', async () => {
    const { guard, authorization, permissions } = setup();
    permissions.resolve.mockResolvedValue(platformAdminPrincipal);
    authorization.can.mockResolvedValue(true);

    const request = authenticatedRequest({
      principal: { userId: 'admin-1', sessionId: 'session-admin' },
      tenant: undefined,
      params: {},
      path: '/me/bookings',
    });

    await expect(
      guard.canActivate(
        createContext(
          BookingController.prototype.read,
          BookingController,
          request,
        ),
      ),
    ).resolves.toBe(true);

    expect(authorization.can).toHaveBeenCalledWith(
      platformAdminPrincipal,
      'booking',
      'read',
      { playerId: 'admin-1' },
      'req-123',
    );
  });

  it('no inyecta playerId en rutas tenant para staff E1', async () => {
    const { guard, authorization, permissions } = setup();
    permissions.resolve.mockResolvedValue(authorizedPrincipal);
    authorization.can.mockResolvedValue(true);

    await expect(
      guard.canActivate(
        createContext(
          BookingController.prototype.read,
          BookingController,
          authenticatedRequest(),
        ),
      ),
    ).resolves.toBe(true);

    const resource = authorization.can.mock.calls[0][3] as Record<
      string,
      unknown
    >;
    expect(resource).toEqual({
      id: 'booking-1',
      establishmentId: 'E1',
    });
    expect(resource).not.toHaveProperty('playerId');
  });

  it('respeta un playerId explícito de authorizationResource', async () => {
    const { guard, authorization, permissions } = setup();
    permissions.resolve.mockResolvedValue(playerPrincipal);
    authorization.can.mockResolvedValue(true);

    const request = authenticatedRequest({
      principal: { userId: 'user_a', sessionId: 'session-a' },
      tenant: undefined,
      params: { id: 'booking-1' },
      path: '/me/bookings/booking-1/cancel',
      authorizationResource: { playerId: 'user_explicit' },
    });

    await expect(
      guard.canActivate(
        createContext(
          BookingController.prototype.cancel,
          BookingController,
          request,
        ),
      ),
    ).resolves.toBe(true);

    expect(authorization.can).toHaveBeenCalledWith(
      playerPrincipal,
      'booking',
      'cancel',
      { id: 'booking-1', playerId: 'user_explicit' },
      'req-123',
    );
  });

  it('no rellena playerId cuando el recurso explícito ya lo declara, aunque sea undefined', async () => {
    const { guard, authorization, permissions } = setup();
    permissions.resolve.mockResolvedValue(playerPrincipal);
    authorization.can.mockResolvedValue(true);

    const request = authenticatedRequest({
      principal: { userId: 'user_a', sessionId: 'session-a' },
      tenant: undefined,
      params: { id: 'booking-1' },
      path: '/me/bookings/booking-1/cancel',
      authorizationResource: { id: 'booking-1', playerId: undefined },
    });

    await expect(
      guard.canActivate(
        createContext(
          BookingController.prototype.cancel,
          BookingController,
          request,
        ),
      ),
    ).resolves.toBe(true);

    expect(authorization.can).toHaveBeenCalledWith(
      playerPrincipal,
      'booking',
      'cancel',
      { id: 'booking-1', playerId: undefined },
      'req-123',
    );
  });
});

class SpaceController {
  @Authorize('space', 'read')
  read(): void {}
}

class EstablishmentController {
  @Authorize('establishment', 'read')
  read(): void {}
}

describe('AuthorizationGuard — resolución de tenant, recurso y auditoría', () => {
  function guardFor(handler: () => void, controller: new () => unknown, request: Record<string, unknown>) {
    const { guard, authorization, permissions } = setup();
    permissions.resolve.mockResolvedValue(authorizedPrincipal);
    authorization.can.mockResolvedValue(true);
    return {
      authorization,
      permissions,
      run: () => guard.canActivate(createContext(handler, controller, request)),
    };
  }

  it.each([
    ['texto plano', 'E9'],
    ['objeto con establishmentId', { establishmentId: 'E9' }],
    ['objeto solo con id', { id: 'E9' }],
  ])('resuelve el tenant desde un %s', async (_label, tenant) => {
    const { permissions, run } = guardFor(
      BookingController.prototype.read,
      BookingController,
      authenticatedRequest({ tenant, params: {} }),
    );

    await expect(run()).resolves.toBe(true);
    expect(permissions.resolve).toHaveBeenCalledWith('user-1', 'E9');
  });

  it('prefiere establishmentId del tenant sobre id', async () => {
    const { permissions, run } = guardFor(
      BookingController.prototype.read,
      BookingController,
      authenticatedRequest({
        tenant: { establishmentId: 'E6', id: 'E7' },
        params: {},
      }),
    );

    await expect(run()).resolves.toBe(true);
    expect(permissions.resolve).toHaveBeenCalledWith('user-1', 'E6');
  });

  it.each([
    ['cadena vacía', ''],
    ['vacío', { establishmentId: '' }],
    ['no textual', { establishmentId: 123 }],
    ['sin campos', {}],
  ])('ignora un tenant %s y cae a los params', async (_label, tenant) => {
    const { permissions, run } = guardFor(
      BookingController.prototype.read,
      BookingController,
      authenticatedRequest({ tenant, params: { establishmentId: 'E1' } }),
    );

    await expect(run()).resolves.toBe(true);
    expect(permissions.resolve).toHaveBeenCalledWith('user-1', 'E1');
  });

  it('ignora un establishmentId vacío del path y resuelve por /establishments/:id', async () => {
    const { permissions, run } = guardFor(
      BookingController.prototype.read,
      BookingController,
      authenticatedRequest({
        tenant: undefined,
        params: { establishmentId: '', id: 'E3' },
        path: '/establishments/E3/bookings',
      }),
    );

    await expect(run()).resolves.toBe(true);
    expect(permissions.resolve).toHaveBeenCalledWith('user-1', 'E3');
  });

  it('compone baseUrl y path para leer el establecimiento', async () => {
    const { permissions, run } = guardFor(
      BookingController.prototype.read,
      BookingController,
      authenticatedRequest({
        tenant: undefined,
        baseUrl: '/api/v1',
        path: '/establishments/E4/bookings',
        params: { id: 'E4' },
      }),
    );

    await expect(run()).resolves.toBe(true);
    expect(permissions.resolve).toHaveBeenCalledWith('user-1', 'E4');
  });

  it('no inventa tenant cuando el path nombra establishments sin :id', async () => {
    const { authorization, permissions, run } = guardFor(
      BookingController.prototype.read,
      BookingController,
      authenticatedRequest({
        tenant: undefined,
        path: '/establishments',
        params: {},
      }),
    );

    await expect(run()).resolves.toBe(true);
    expect(permissions.resolve).toHaveBeenCalledWith('user-1', undefined);
    // Sin tenant el recurso propio se ancla al principal.
    expect(authorization.can).toHaveBeenCalledWith(
      authorizedPrincipal,
      'booking',
      'read',
      { playerId: 'user-1' },
      'req-123',
    );
  });

  it('resuelve :id en una ruta de recurso establishment', async () => {
    const { authorization, permissions, run } = guardFor(
      EstablishmentController.prototype.read,
      EstablishmentController,
      authenticatedRequest({
        tenant: undefined,
        path: '/venues/E5',
        params: { id: 'E5' },
      }),
    );

    await expect(run()).resolves.toBe(true);
    expect(permissions.resolve).toHaveBeenCalledWith('user-1', 'E5');
    expect(authorization.can).toHaveBeenCalledWith(
      authorizedPrincipal,
      'establishment',
      'read',
      { id: 'E5', establishmentId: 'E5' },
      'req-123',
    );
  });

  it('no usa un :id no textual como establecimiento', async () => {
    const { authorization, permissions, run } = guardFor(
      EstablishmentController.prototype.read,
      EstablishmentController,
      authenticatedRequest({
        tenant: undefined,
        path: '/venues',
        params: { id: 123 },
      }),
    );

    await expect(run()).resolves.toBe(true);
    expect(permissions.resolve).toHaveBeenCalledWith('user-1', undefined);
    expect(authorization.can).toHaveBeenCalledWith(
      authorizedPrincipal,
      'establishment',
      'read',
      undefined,
      'req-123',
    );
  });

  it('toma el id del parámetro <recurso>Id', async () => {
    const { authorization, run } = guardFor(
      SpaceController.prototype.read,
      SpaceController,
      authenticatedRequest({
        tenant: { establishmentId: 'E1' },
        params: { establishmentId: 'E1', spaceId: 'S1' },
      }),
    );

    await expect(run()).resolves.toBe(true);
    expect(authorization.can.mock.calls[0][3]).toStrictEqual({
      id: 'S1',
      establishmentId: 'E1',
    });
  });

  it('cae a params.id cuando no hay parámetro <recurso>Id', async () => {
    const { authorization, run } = guardFor(
      SpaceController.prototype.read,
      SpaceController,
      authenticatedRequest({
        tenant: { establishmentId: 'E1' },
        params: { establishmentId: 'E1', id: 'S2' },
      }),
    );

    await expect(run()).resolves.toBe(true);
    expect(authorization.can.mock.calls[0][3]).toStrictEqual({
      id: 'S2',
      establishmentId: 'E1',
    });
  });

  it('omite id y establishmentId cuando la ruta no los aporta', async () => {
    const { authorization, run } = guardFor(
      SpaceController.prototype.read,
      SpaceController,
      authenticatedRequest({ tenant: undefined, path: '/spaces', params: {} }),
    );

    await expect(run()).resolves.toBe(true);
    // Sin ningún atributo el recurso no se envía a Cerbos.
    expect(authorization.can.mock.calls[0][3]).toBeUndefined();
  });

  it('ignora un authorizationResource que no es objeto', async () => {
    const { authorization, run } = guardFor(
      BookingController.prototype.create,
      BookingController,
      authenticatedRequest({
        tenant: undefined,
        path: '/bookings',
        params: {},
        authorizationResource: 'texto-suelto',
      }),
    );

    await expect(run()).resolves.toBe(true);
    expect(authorization.can.mock.calls[0][3]).toStrictEqual({
      playerId: 'user-1',
    });
  });

  it('no inyecta playerId en recursos que no son booking', async () => {
    const { authorization, run } = guardFor(
      SpaceController.prototype.read,
      SpaceController,
      authenticatedRequest({
        tenant: { establishmentId: 'E1' },
        params: { establishmentId: 'E1' },
      }),
    );

    await expect(run()).resolves.toBe(true);
    expect(authorization.can.mock.calls[0][3]).toStrictEqual({
      establishmentId: 'E1',
    });
  });

  it('deja que los atributos explícitos pisen los derivados de la ruta', async () => {
    const { authorization, run } = guardFor(
      BookingController.prototype.read,
      BookingController,
      authenticatedRequest({
        tenant: { establishmentId: 'E1' },
        params: { id: 'booking-1', establishmentId: 'E1' },
        authorizationResource: {
          id: 'booking-explicit',
          establishmentId: 'E2',
          status: 'confirmed',
        },
      }),
    );

    await expect(run()).resolves.toBe(true);
    expect(authorization.can.mock.calls[0][3]).toStrictEqual({
      id: 'booking-explicit',
      establishmentId: 'E2',
      status: 'confirmed',
    });
  });

  it('registra el tenant y limpia la query de la ruta auditada', async () => {
    const info = jest.fn();
    const logger = { raw: { info } } as unknown as AppLogger;
    const { guard, authorization, permissions } = setup(logger);
    permissions.resolve.mockResolvedValue(authorizedPrincipal);
    authorization.can.mockResolvedValue(true);

    await guard.canActivate(
      createContext(
        BookingController.prototype.read,
        BookingController,
        authenticatedRequest({
          originalUrl: '/bookings?status=confirmed',
          path: '/me',
        }),
      ),
    );

    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({
        route: '/bookings',
        establishmentId: 'E1',
        actorId: 'user-1',
      }),
      'authorization_decision',
    );
  });

  it('usa path cuando no hay originalUrl y registra establishmentId nulo', async () => {
    const info = jest.fn();
    const logger = { raw: { info } } as unknown as AppLogger;
    const { guard, authorization, permissions } = setup(logger);
    permissions.resolve.mockResolvedValue(playerPrincipal);
    authorization.can.mockResolvedValue(true);

    await guard.canActivate(
      createContext(
        BookingController.prototype.read,
        BookingController,
        authenticatedRequest({
          principal: { userId: 'user_a', sessionId: 'session-a' },
          tenant: undefined,
          originalUrl: undefined,
          path: '/me/bookings?page=2',
          params: { id: 'booking-1' },
        }),
      ),
    );

    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({
        route: '/me/bookings',
        establishmentId: null,
        actorId: 'user_a',
      }),
      'authorization_decision',
    );
  });

  it('registra ruta vacía cuando no hay originalUrl ni path', async () => {
    const info = jest.fn();
    const logger = { raw: { info } } as unknown as AppLogger;
    const { guard, authorization, permissions } = setup(logger);
    permissions.resolve.mockResolvedValue(playerPrincipal);
    authorization.can.mockResolvedValue(true);

    await guard.canActivate(
      createContext(
        BookingController.prototype.read,
        BookingController,
        authenticatedRequest({
          principal: { userId: 'user_a', sessionId: 'session-a' },
          tenant: undefined,
          originalUrl: undefined,
          path: undefined,
          params: { id: 'booking-1' },
        }),
      ),
    );

    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({ route: '', establishmentId: null }),
      'authorization_decision',
    );
  });

  it('tolera una petición propia sin objeto params', async () => {
    const { authorization, permissions, run } = guardFor(
      BookingController.prototype.read,
      BookingController,
      authenticatedRequest({
        tenant: undefined,
        params: undefined,
        path: '/bookings',
      }),
    );

    await expect(run()).resolves.toBe(true);
    expect(permissions.resolve).toHaveBeenCalledWith('user-1', undefined);
    expect(authorization.can).toHaveBeenCalledWith(
      authorizedPrincipal,
      'booking',
      'read',
      { playerId: 'user-1' },
      'req-123',
    );
  });

  it('tolera una petición de establishment sin objeto params', async () => {
    const { authorization, permissions, run } = guardFor(
      EstablishmentController.prototype.read,
      EstablishmentController,
      authenticatedRequest({
        tenant: undefined,
        params: undefined,
        path: '/venues',
      }),
    );

    await expect(run()).resolves.toBe(true);
    expect(permissions.resolve).toHaveBeenCalledWith('user-1', undefined);
    expect(authorization.can.mock.calls[0][3]).toBeUndefined();
  });

  it('no toma un :id de /bookings como establecimiento', async () => {
    const { permissions, run } = guardFor(
      BookingController.prototype.read,
      BookingController,
      authenticatedRequest({
        tenant: undefined,
        path: '/bookings/booking-1',
        params: { id: 'booking-1' },
      }),
    );

    await expect(run()).resolves.toBe(true);
    expect(permissions.resolve).toHaveBeenCalledWith('user-1', undefined);
  });

  it('no falla cuando la ruta de establishments llega sin params', async () => {
    const { permissions, run } = guardFor(
      BookingController.prototype.read,
      BookingController,
      authenticatedRequest({
        tenant: undefined,
        path: '/establishments/E4/bookings',
        params: undefined,
      }),
    );

    await expect(run()).resolves.toBe(true);
    expect(permissions.resolve).toHaveBeenCalledWith('user-1', undefined);
  });

  it('ignora un parámetro <recurso>Id que no es texto', async () => {
    const { authorization, run } = guardFor(
      SpaceController.prototype.read,
      SpaceController,
      authenticatedRequest({
        tenant: { establishmentId: 'E1' },
        params: { establishmentId: 'E1', spaceId: 123, id: 'S2' },
      }),
    );

    await expect(run()).resolves.toBe(true);
    expect(authorization.can.mock.calls[0][3]).toStrictEqual({
      id: 'S2',
      establishmentId: 'E1',
    });
  });
});
