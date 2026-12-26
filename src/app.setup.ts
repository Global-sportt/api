import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { static as expressStatic } from 'express';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { AppConfigService } from './config/app-config.service';
import { setupSwagger } from './docs/swagger';
import { IDEMPOTENCY_HEADER } from './common/http/idempotency-key';

export interface ConfigureAppOptions {
  swagger?: boolean;
}

export function configureApp(
  app: INestApplication,
  config: AppConfigService,
  options: ConfigureAppOptions = {},
): void {
  const express = app.getHttpAdapter().getInstance();
  express.set('trust proxy', config.env.TRUST_PROXY ? 1 : false);
  express.disable('x-powered-by');

  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
    }),
  );
  app.use(cookieParser());

  // Portadas propias por deporte: las mismas rutas que publica el catálogo de
  // sedes (`/static/space-covers/<deporte>.jpg`). Se sirven antes del prefijo
  // de la API para que funcionen en el mismo dominio sin proxy adicional.
  express.use(
    '/static/space-covers',
    expressStatic(join(__dirname, 'assets', 'space-covers'), {
      maxAge: '7d',
    }),
  );

  app.enableCors({
    origin: config.corsOrigins,
    credentials: true,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'content-type',
      'authorization',
      'x-csrf-token',
      'x-request-id',
      'accept',
      'if-none-match',
      IDEMPOTENCY_HEADER,
    ],
    exposedHeaders: ['x-request-id', 'ETag', 'X-Permissions-Version'],
    maxAge: 600,
  });

  app.setGlobalPrefix(config.env.API_PREFIX, {
    exclude: ['health/live', 'health/ready'],
  });

  if (options.swagger !== false && config.docsEnabled) {
    setupSwagger(app, config);
  }
}
