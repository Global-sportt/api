import { HttpException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Request, Response } from 'express';
import { AppError } from '@/common/errors/app-error';
import type { AppLogger } from '@/common/logging/app-logger.service';
import { ProblemDetailsFilter } from '@/common/filters/problem-details.filter';

function harness(request: Partial<Request> = {}) {
  const logger = { raw: { error: jest.fn() } };
  const response = {
    headersSent: false,
    status: jest.fn(),
    type: jest.fn(),
    json: jest.fn(),
  };
  response.status.mockReturnValue(response);
  response.type.mockReturnValue(response);
  response.json.mockReturnValue(response);

  const req = {
    id: 'req-123',
    method: 'POST',
    originalUrl: '/me/profile?x=1',
    principal: { userId: 'user-1' },
    ...request,
  } as unknown as Request;
  const host = {
    switchToHttp: () => ({
      getResponse: () => response as unknown as Response,
      getRequest: () => req,
    }),
  };
  const filter = new ProblemDetailsFilter(
    logger as unknown as AppLogger,
  );
  return { filter, host: host as never, logger, response };
}

describe('ProblemDetailsFilter · errores con cuerpo', () => {
  it('conserva código, mensaje, detalles y trace_id de un AppError', () => {
    const { filter, host, response } = harness();

    filter.catch(
      new AppError(403, 'PERMISSION_DENIED', 'Sin permiso para esta sede.', {
        reasons: ['falta permiso'],
      }),
      host,
    );

    expect(response.status).toHaveBeenCalledWith(403);
    expect(response.type).toHaveBeenCalledWith('application/problem+json');
    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'about:blank',
        title: 'Forbidden',
        status: 403,
        code: 'PERMISSION_DENIED',
        message: 'Sin permiso para esta sede.',
        details: { reasons: ['falta permiso'] },
        trace_id: 'req-123',
        path: '/me/profile',
      }),
    );
  });

  it('oculta el mensaje y los detalles de cualquier 5xx y lo registra', () => {
    const { filter, host, logger, response } = harness();
    const failure = new Error('password=secreto no puede salir');

    filter.catch(failure, host);

    expect(response.status).toHaveBeenCalledWith(500);
    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 500,
        code: 'INTERNAL_ERROR',
        message: 'Ocurrió un error interno. Intenta de nuevo más tarde.',
        trace_id: 'req-123',
      }),
    );
    const body = response.json.mock.calls[0][0] as Record<string, unknown>;
    expect(body.details).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain('secreto');
    expect(logger.raw.error).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'unhandled_exception',
        requestId: 'req-123',
        method: 'POST',
        path: '/me/profile',
        userId: 'user-1',
      }),
      'request_failed',
    );
  });

  it('normaliza un 429 con copy en español y su código por defecto', () => {
    const { filter, host, response } = harness();

    filter.catch(new HttpException('Too Many Requests', 429), host);

    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Demasiadas solicitudes. Intenta de nuevo más tarde.',
      }),
    );
  });
});

describe('ProblemDetailsFilter · valores por defecto y bordes', () => {
  it('usa el mensaje por defecto de un 400 cuando la excepción no trae texto', () => {
    const { filter, host, response } = harness();

    filter.catch(new HttpException({}, 400), host);

    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 400,
        code: 'BAD_REQUEST',
        message: 'La solicitud no es válida.',
      }),
    );
  });

  it('traduce errores conocidos de Prisma sin exponer el mensaje técnico', () => {
    const { filter, host, response } = harness();

    filter.catch(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: 'test',
      }),
      host,
    );

    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 409,
        code: 'CONFLICT',
        message: 'El recurso ya existe.',
      }),
    );
  });

  it('enmascara mensaje y detalles de un AppError 500 y lo registra', () => {
    const { filter, host, logger, response } = harness();

    filter.catch(
      new AppError(500, 'INTERNAL_ERROR', 'mensaje técnico', {
        secret: 'no debe salir',
      }),
      host,
    );

    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 500,
        code: 'INTERNAL_ERROR',
        message: 'Ocurrió un error interno. Intenta de nuevo más tarde.',
      }),
    );
    const body = response.json.mock.calls[0][0] as Record<string, unknown>;
    expect(body.details).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain('no debe salir');
    expect(logger.raw.error).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(AppError) }),
      'request_failed',
    );
  });

  it('registra un 5xx aunque las cabeceras ya salieron y no intenta responder', () => {
    const { filter, host, logger, response } = harness();
    response.headersSent = true;
    const failure = new Error('tarde');

    filter.catch(failure, host);

    expect(response.status).not.toHaveBeenCalled();
    expect(response.json).not.toHaveBeenCalled();
    expect(logger.raw.error).toHaveBeenCalledWith(
      expect.objectContaining({ err: failure, event: 'unhandled_exception' }),
      'request_failed',
    );
  });
});

function roleHarness() {
  const logger = { raw: { error: jest.fn() } };
  const response = {
    headersSent: false,
    status: jest.fn(),
    type: jest.fn(),
    json: jest.fn(),
  };
  response.status.mockReturnValue(response);
  response.type.mockReturnValue(response);
  response.json.mockReturnValue(response);

  const request = {
    id: 'req-403',
    method: 'GET',
    originalUrl: '/reports',
  } as unknown as Request;
  const host = {
    switchToHttp: () => ({
      getResponse: () => response as unknown as Response,
      getRequest: () => request,
    }),
  } as never;

  return {
    filter: new ProblemDetailsFilter(logger as unknown as AppLogger),
    host,
    response,
  };
}

describe('ProblemDetailsFilter · 403 sin cuerpo', () => {
  it('describe el rol cuando el guard no envía mensaje ni código', () => {
    const { filter, host, response } = roleHarness();

    filter.catch(new HttpException({}, 403), host);

    expect(response.status).toHaveBeenCalledWith(403);
    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 403,
        code: 'FORBIDDEN',
        message: 'Tu rol no tiene permiso para realizar esta acción.',
      }),
    );
  });

  it('respeta el mensaje y código explícitos de un 403', () => {
    const { filter, host, response } = roleHarness();

    filter.catch(new HttpException({ code: 'CAPABILITY_DENIED', message: 'Plan insuficiente.' }, 403), host);

    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 403,
        code: 'CAPABILITY_DENIED',
        message: 'Plan insuficiente.',
      }),
    );
  });
});
