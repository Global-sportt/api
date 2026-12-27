import type { NextFunction, Request, Response } from 'express';
import { AppError } from '@/common/errors/app-error';
import type { PermissionResolver } from '@/common/authz/authorization.types';
import {
  EVENTOS_ACCESS_DENIED_CODE,
  EventsAccessMiddleware,
} from '@/common/middleware/events-access.middleware';

const USER_ID = '11111111-1111-4111-8111-111111111111';

function buildMiddleware(permissions: Record<string, string>) {
  const resolve = jest.fn().mockResolvedValue({
    userId: USER_ID,
    permissions,
    isPlatformAdmin: false,
  });
  const middleware = new EventsAccessMiddleware({
    resolve,
  } as unknown as PermissionResolver);

  return { middleware, resolve };
}

function requestWithPrincipal(principal = { userId: USER_ID }): Request {
  return { principal } as unknown as Request;
}

describe('EventsAccessMiddleware', () => {
  it('deja pasar cuando el principal tiene un permiso del grupo eventos', async () => {
    const { middleware, resolve } = buildMiddleware({
      'eventos:read': 'own',
    });
    const next = jest.fn() as NextFunction;

    await middleware.use(
      requestWithPrincipal(),
      {} as Response,
      next,
    );

    expect(resolve).toHaveBeenCalledWith(USER_ID);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('rechaza con 403 cuando el principal no tiene ningún permiso eventos', async () => {
    const { middleware } = buildMiddleware({
      'booking:read': 'own',
    });
    const next = jest.fn() as NextFunction;

    await expect(
      middleware.use(requestWithPrincipal(), {} as Response, next),
    ).rejects.toMatchObject({
      code: EVENTOS_ACCESS_DENIED_CODE,
      status: 403,
    });
    expect(next).not.toHaveBeenCalled();
  });

  it('no adelanta el 401 cuando falta el principal', async () => {
    const { middleware, resolve } = buildMiddleware({});
    const next = jest.fn() as NextFunction;

    await middleware.use({} as Request, {} as Response, next);

    expect(resolve).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('expone el error como AppError con mensaje en español', async () => {
    const { middleware } = buildMiddleware({});

    await expect(
      middleware.use(requestWithPrincipal(), {} as Response, jest.fn()),
    ).rejects.toBeInstanceOf(AppError);
  });
});
