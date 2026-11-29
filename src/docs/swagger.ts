import type { INestApplication } from '@nestjs/common';
import {
  DocumentBuilder,
  SwaggerModule,
  type OpenAPIObject,
} from '@nestjs/swagger';
import { AppConfigService } from '../config/app-config.service';
import { CSRF_COOKIE, REFRESH_COOKIE } from '../modules/auth/auth.constants';
import { SWAGGER_TAGS } from './swagger-tags';

/**
 * Document metadata shared by the running app and the contract test. The
 * client sections are declared first so Swagger UI lists `Portal web` before
 * `App móvil`; module tags stay as a secondary index.
 */
export function buildSwaggerConfig(
  apiPublicUrl: string,
): Omit<OpenAPIObject, 'paths'> {
  const builder = new DocumentBuilder()
    .setTitle('API de reservas deportivas')
    .setDescription(
      'Autenticación con correo/contraseña y Google OAuth. Access token corto + refresh rotatorio.',
    )
    .setVersion('1.0.0')
    .addServer(apiPublicUrl)
    .addBearerAuth(
      {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description: 'Access token de 15 minutos.',
      },
      'access-token',
    )
    .addCookieAuth(
      REFRESH_COOKIE,
      {
        type: 'apiKey',
        in: 'cookie',
        name: REFRESH_COOKIE,
        description:
          'Cookie httpOnly de refresh. Requiere el header X-CSRF-Token con el valor de ' +
          CSRF_COOKIE +
          '.',
      },
      'refresh-cookie',
    );

  for (const tag of SWAGGER_TAGS) {
    builder.addTag(tag.name, tag.description);
  }

  return builder.build();
}

export function setupSwagger(
  app: INestApplication,
  config: AppConfigService,
): void {
  const document = SwaggerModule.createDocument(
    app,
    buildSwaggerConfig(config.env.API_PUBLIC_URL),
    {
      operationIdFactory: (controllerKey: string, methodKey: string) =>
        `${controllerKey}_${methodKey}`,
    },
  );

  const docsPath = `${config.env.API_PREFIX}/docs`;
  SwaggerModule.setup(docsPath, app, document, {
    jsonDocumentUrl: `${config.env.API_PREFIX}/docs-json`,
    swaggerOptions: {
      persistAuthorization: true,
      displayRequestDuration: true,
    },
  });
}
