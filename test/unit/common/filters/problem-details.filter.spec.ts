import { HttpException } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { AppLogger } from '@/common/logging/app-logger.service';
import { ProblemDetailsFilter } from '@/common/filters/problem-details.filter';

function harness() {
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
    const { filter, host, response } = harness();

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
    const { filter, host, response } = harness();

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
