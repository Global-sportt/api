import type { Request, Response } from 'express';

/**
 * Respuesta `application/problem+json` para los rechazos que ocurren antes de
 * llegar al controlador (middlewares). Misma forma que el filtro global para
 * que el cliente del portal lea un solo contrato de error.
 */
export function sendProblem(
  req: Request,
  res: Response,
  status: number,
  code: string,
  message: string,
): void {
  res
    .status(status)
    .type('application/problem+json')
    .json({
      type: 'about:blank',
      title: status === 400 ? 'Bad Request' : 'Forbidden',
      status,
      code,
      message,
      trace_id: req.id,
      timestamp: new Date().toISOString(),
      path: req.path,
    });
}
