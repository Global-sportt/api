import type { NextFunction, Request, Response } from 'express';
import type { AppConfigService } from '@/config/app-config.service';
import {
  BrowserRequestMiddleware,
} from '@/common/middleware/browser-request.middleware';
import { EVIL_ORIGIN, GATEWAY_ORIGIN, LOCAL_API_URL, LOCAL_WEB_APP_URL } from '../mocks/common-fixtures';


const ORIGIN = LOCAL_WEB_APP_URL;

function buildConfig(): AppConfigService {
  return {
    corsOrigins: [ORIGIN],
    jwtAudience: 'reservas-web-test',
    env: {
      API_PREFIX: 'api/v1',
      API_PUBLIC_URL: LOCAL_API_URL,
    },
  } as unknown as AppConfigService;
}

function token(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
    .toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.signature`;
}

const WEB_TOKEN = token({ aud: 'reservas-web-test', cli: 'web' });
const MOBILE_TOKEN = token({ aud: 'reservas-mobile', cli: 'mobile' });

interface MockRequest {
  method: string;
  path: string;
  url: string;
  id: string;
  headers: Record<string, string>;
  cookies: Record<string, string>;
}

function buildRequest(overrides: Partial<MockRequest> = {}): MockRequest {
  return {
    method: 'POST',
    path: '/api/v1/auth/login',
    url: '/api/v1/auth/login',
    id: 'req-1',
    headers: { origin: ORIGIN },
    cookies: {},
    ...overrides,
  };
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

describe('BrowserRequestMiddleware', () => {
  const middleware = new BrowserRequestMiddleware(buildConfig());
  let next: jest.Mock;

  beforeEach(() => {
    next = jest.fn();
  });

  function run(req: MockRequest) {
    const res = buildResponse();
    middleware.use(
      req as unknown as Request,
      res as unknown as Response,
      next as unknown as NextFunction,
    );
    return res;
  }

  it('deja pasar la petición del portal con su origen exacto', () => {
    const res = run(buildRequest());

    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });

  it('deja pasar el origen público de la API para probar Swagger', () => {
    const res = run(
      buildRequest({ headers: { origin: LOCAL_API_URL } }),
    );

    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });

  it('rechaza un origen ajeno con problem+json antes del controlador', () => {
    const res = run(
      buildRequest({ headers: { origin: EVIL_ORIGIN } }),
    );

    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.type).toHaveBeenCalledWith('application/problem+json');
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 403,
        code: 'CSRF_ORIGIN_REJECTED',
        path: '/api/v1/auth/login',
        trace_id: 'req-1',
      }),
    );
  });

  it('responde el preflight sin tocar el origen (lo hace CORS)', () => {
    const res = run(
      buildRequest({
        method: 'OPTIONS',
        headers: { origin: EVIL_ORIGIN },
      }),
    );

    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });

  it('exime el webhook firmado de la pasarela', () => {
    const res = run(
      buildRequest({
        path: '/api/v1/webhooks/davipay',
        headers: { origin: GATEWAY_ORIGIN },
      }),
    );

    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });

  it('exime el callback OAuth del portal', () => {
    const res = run(
      buildRequest({
        method: 'GET',
        path: '/api/v1/auth/oauth/google/callback/',
        url: '/api/v1/auth/oauth/google/callback/?code=x',
        headers: {},
      }),
    );

    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });

  it('permite el refresh móvil con token en el body y sin cabeceras de navegador', () => {
    const res = run(
      buildRequest({
        path: '/api/v1/auth/refresh',
        url: '/api/v1/auth/refresh',
        headers: {},
      }),
    );

    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });

  it('exige Origin a una escritura con cookie de sesión', () => {
    const res = run(
      buildRequest({
        path: '/api/v1/bookings/b-1',
        url: '/api/v1/bookings/b-1',
        method: 'DELETE',
        headers: {},
        cookies: { reservas_refresh: 'v1.session.secret' },
      }),
    );

    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'ORIGIN_REQUIRED' }),
    );
  });

  it('rechaza una sesión del portal por audiencia sin Origin ni metadatos', () => {
    const res = run(
      buildRequest({
        path: '/api/v1/auth/logout',
        url: '/api/v1/auth/logout',
        method: 'POST',
        headers: { authorization: `Bearer ${WEB_TOKEN}` },
        cookies: {},
      }),
    );

    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'ORIGIN_REQUIRED' }),
    );
  });

  it('deja pasar la sesión del portal si el navegador aporta metadatos', () => {
    const res = run(
      buildRequest({
        path: '/api/v1/auth/logout',
        url: '/api/v1/auth/logout',
        method: 'POST',
        headers: {
          authorization: `Bearer ${WEB_TOKEN}`,
          'sec-fetch-site': 'same-origin',
          'sec-fetch-mode': 'cors',
          'sec-fetch-dest': 'empty',
        },
        cookies: {},
      }),
    );

    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });

  it('no exige cabeceras de navegador a un móvil autenticado', () => {
    const res = run(
      buildRequest({
        path: '/api/v1/auth/refresh',
        url: '/api/v1/auth/refresh',
        method: 'POST',
        headers: { authorization: `Bearer ${MOBILE_TOKEN}` },
        cookies: {},
      }),
    );

    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });

  it('exime el webhook aunque traiga un token de portal', () => {
    const res = run(
      buildRequest({
        path: '/api/v1/webhooks/davipay',
        url: '/api/v1/webhooks/davipay',
        method: 'POST',
        headers: { authorization: `Bearer ${WEB_TOKEN}` },
        cookies: {},
      }),
    );

    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });
});
