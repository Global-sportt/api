import type { INestApplication } from '@nestjs/common';
import {
  DocumentBuilder,
  SwaggerModule,
  type OpenAPIObject,
  type OperationObject,
} from '@nestjs/swagger';
import { AppConfigService } from '@/config/app-config.service';
import { CSRF_COOKIE, REFRESH_COOKIE } from '@/modules/auth/auth.constants';
import { SWAGGER_TAGS } from './swagger-tags';

const HTTP_METHODS = [
  'get',
  'put',
  'post',
  'delete',
  'options',
  'head',
  'patch',
  'trace',
] as const;

const PROBLEM_JSON = 'application/problem+json';
const PROBLEM_REF = '#/components/schemas/ProblemDetails';

/** Shared `application/problem+json` body produced by the exception filter. */
const PROBLEM_DETAILS_SCHEMA: Record<string, unknown> = {
  type: 'object',
  required: [
    'type',
    'title',
    'status',
    'code',
    'message',
    'trace_id',
    'timestamp',
    'path',
  ],
  properties: {
    type: { type: 'string', example: 'about:blank' },
    title: { type: 'string', example: 'Unauthorized' },
    status: { type: 'integer', example: 401 },
    code: { type: 'string', example: 'UNAUTHENTICATED' },
    message: { type: 'string', example: 'Falta el access token.' },
    details: { nullable: true, description: 'Detalle opcional del error.' },
    trace_id: { type: 'string', example: 'b1e4f0c9a2d34e56' },
    timestamp: {
      type: 'string',
      format: 'date-time',
      example: '2026-12-13T14:00:05.000Z',
    },
    path: { type: 'string', example: '/api/v1/bookings' },
  },
} as const;

function problemResponse(description: string) {
  return {
    description,
    content: {
      [PROBLEM_JSON]: { schema: { $ref: PROBLEM_REF } },
    },
  };
}

/**
 * Document metadata shared by the running app and the contract test. Client
 * sections are declared first so Swagger UI lists `Portal web` before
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

/**
 * Completes the generated document with the responses every protected
 * operation really returns: `401` for any operation that reads credentials and
 * `403` for operations declared with `@Authorize` (whose catalogue permission
 * is exported as `x-permission`). Explicit controller responses always win.
 */
export function decorateDocument(document: OpenAPIObject): OpenAPIObject {
  document.components = document.components ?? {};
  document.components.schemas = {
    ...document.components.schemas,
    ProblemDetails: PROBLEM_DETAILS_SCHEMA,
  };

  for (const pathItem of Object.values(document.paths)) {
    for (const method of HTTP_METHODS) {
      const operation = pathItem?.[method] as
        | (OperationObject & Record<string, unknown>)
        | undefined;

      if (!operation) continue;

      operation.responses = operation.responses ?? {};

      const requiresCredentials =
        Array.isArray(operation.security) && operation.security.length > 0;

      if (requiresCredentials && !operation.responses['401']) {
        operation.responses['401'] = problemResponse(
          'Falta el access token o no es válido.',
        );
      }

      if (operation['x-permission'] && !operation.responses['403']) {
        operation.responses['403'] = problemResponse(
          'La política de autorización niega el permiso declarado.',
        );
      }
    }
  }

  return document;
}

export function setupSwagger(
  app: INestApplication,
  config: AppConfigService,
): void {
  const document = decorateDocument(
    SwaggerModule.createDocument(
      app,
      buildSwaggerConfig(config.env.API_PUBLIC_URL),
      {
        operationIdFactory: (controllerKey: string, methodKey: string) =>
          `${controllerKey}_${methodKey}`,
      },
    ),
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
