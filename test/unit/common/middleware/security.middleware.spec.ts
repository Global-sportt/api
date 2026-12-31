import type { NextFunction, Request, Response } from 'express';
import type { AppConfigService } from '@/config/app-config.service';
import { SecurityMiddleware } from '@/common/middleware/security.middleware';
import { CSRF_COOKIE, REFRESH_COOKIE } from '@/modules/auth/auth.constants';

function buildConfig(): AppConfigService {
  return { env: { API_PREFIX: 'api/v1' } } as unknown as AppConfigService;
}

function buildRequest(overrides: Partial<Record<string, unknown>> = {}): Request {
  return {
    method: 'POST',
    path: '/api/v1/auth/login',
    id: 'req-1',
    headers: {},
    cookies: {},
    ...overrides,
  } as unknown as Request;
}

function buildResponse() {
  const res = {
    status: jest.fn(),
    type: jest.fn(),
    json: jest.fn(),
  };
  res.status.mockReturnValue(res);
  res.type.mockReturnValue(res);
  res.json.mockReturnValue(res);
  return res;
}

describe('SecurityMiddleware', () => {
  const middleware = new SecurityMiddleware(buildConfig());
  let next: jest.Mock;

  beforeEach(() => {
    next = jest.fn();
  });

  it('exime del doble envío CSRF las rutas públicas de WhatsApp', () => {
    for (const path of [
      '/api/v1/auth/whatsapp/code',
      '/api/v1/auth/whatsapp/verify',
    ]) {
      const res = buildResponse();
      // Una cookie de sesión vieja del navegador no debe frenar estas rutas.
      middleware.use(
        buildRequest({ path, cookies: { [REFRESH_COOKIE]: 'refresh-viejo' } }),
        res as unknown as Response,
        next as unknown as NextFunction,
      );
      expect(res.status).not.toHaveBeenCalled();
    }
    expect(next).toHaveBeenCalledTimes(2);
  });

  it('sigue exigiendo el token CSRF en una ruta protegida con cookie de refresco', () => {
    const res = buildResponse();
    middleware.use(
      buildRequest({
        path: '/api/v1/bookings',
        cookies: { [REFRESH_COOKIE]: 'refresh-vigente' },
      }),
      res as unknown as Response,
      next as unknown as NextFunction,
    );

    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'CSRF_TOKEN_INVALID' }),
    );
  });

  it('acepta la coincidencia de la cookie y el header CSRF', () => {
    const res = buildResponse();
    middleware.use(
      buildRequest({
        path: '/api/v1/bookings',
        cookies: { [REFRESH_COOKIE]: 'refresh-vigente', [CSRF_COOKIE]: 'csrf-1' },
        headers: { 'x-csrf-token': 'csrf-1' },
      }),
      res as unknown as Response,
      next as unknown as NextFunction,
    );

    expect(res.status).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
  });
});
