import express from 'express';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { configureApp } from './app.setup';
import type { AppConfigService } from './config/app-config.service';

describe('configureApp · portadas estáticas', () => {
  function buildApp() {
    const server = express();
    const app = {
      getHttpAdapter: () => ({ getInstance: () => server }),
      use: (middleware: express.RequestHandler) => server.use(middleware),
      enableCors: jest.fn(),
      setGlobalPrefix: jest.fn(),
    } as unknown as INestApplication;
    const config = {
      env: { TRUST_PROXY: false, API_PREFIX: 'api/v1' },
      corsOrigins: [],
      docsEnabled: false,
    } as unknown as AppConfigService;

    configureApp(app, config, { swagger: false });
    return { server, app };
  }

  it('sirve las portadas propias por deporte antes del prefijo de la API', async () => {
    const { server, app } = buildApp();

    const response = await request(server).get(
      '/static/space-covers/futbol.jpg',
    );

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toMatch(/image\/jpeg/);
    expect(response.headers['cache-control']).toContain('max-age=604800');
    expect(response.body.length).toBeGreaterThan(5_000);
    expect(app.setGlobalPrefix).toHaveBeenCalledWith(
      'api/v1',
      expect.any(Object),
    );
  });

  it('responde 404 para una portada inexistente sin caer en el prefijo', async () => {
    const { server } = buildApp();

    const response = await request(server).get(
      '/static/space-covers/no-existe.jpg',
    );

    expect(response.status).toBe(404);
  });
});
