// `@cerbos/orm-prisma` imports the ESM-only `@cerbos/core`; the document scan
// only reads controller metadata, so the plan constants are stubbed.
jest.mock('@cerbos/core', () => ({
  PlanKind: {
    ALWAYS_ALLOWED: 'KIND_ALWAYS_ALLOWED',
    ALWAYS_DENIED: 'KIND_ALWAYS_DENIED',
    CONDITIONAL: 'KIND_CONDITIONAL',
  },
}));

import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  SwaggerModule,
  type OpenAPIObject,
  type OperationObject,
} from '@nestjs/swagger';
import { buildSwaggerConfig, decorateDocument } from '@/docs/swagger';
import {
  CLIENT_TAGS,
  MOBILE_APP_TAG,
  PORTAL_WEB_TAG,
} from '@/docs/swagger-tags';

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

interface DocumentedOperation {
  method: string;
  path: string;
  operation: OperationObject;
}

type LooseOperation = OperationObject & Record<string, unknown>;

function documentedOperations(
  document: OpenAPIObject,
): DocumentedOperation[] {
  return Object.entries(document.paths).flatMap(([path, item]) =>
    HTTP_METHODS.flatMap((method) => {
      const operation = item[method] as OperationObject | undefined;

      return operation
        ? [{ method: method.toUpperCase(), path, operation }]
        : [];
    }),
  );
}

function operationAt(
  document: OpenAPIObject,
  path: string,
  method: (typeof HTTP_METHODS)[number],
): LooseOperation {
  const operation = document.paths[path]?.[method] as
    | LooseOperation
    | undefined;

  if (!operation) throw new Error(`Missing operation ${method} ${path}`);
  return operation;
}

function clientTags(operation: OperationObject): string[] {
  return (operation.tags ?? []).filter((tag) =>
    (CLIENT_TAGS as readonly string[]).includes(tag),
  );
}

function requestExampleKeys(operation: LooseOperation): string[] {
  const content = (
    operation.requestBody as
      | { content?: Record<string, { examples?: Record<string, unknown> }> }
      | undefined
  )?.content?.['application/json'];

  return Object.keys(content?.examples ?? {}).sort();
}

function bodyRef(operation: LooseOperation): string {
  const schema = (
    operation.requestBody as
      | { content?: Record<string, { schema?: { $ref?: string } }> }
      | undefined
  )?.content?.['application/json']?.schema;

  if (!schema?.$ref) throw new Error('Request body without $ref');
  return schema.$ref.split('/').pop() as string;
}

function responseBody(operation: OperationObject, status: string) {
  return (
    operation.responses?.[status] as
      | {
          content?: Record<string, { schema?: { example?: unknown } }>;
        }
      | undefined
  )?.content?.['application/json']?.schema?.example;
}

function responseSchemaRef(
  operation: OperationObject,
  status: string,
): string | undefined {
  return (
    operation.responses?.[status] as
      | {
          content?: Record<string, { schema?: { $ref?: string } }>;
        }
      | undefined
  )?.content?.['application/json']?.schema?.$ref;
}

type LooseProperty = {
  type?: string;
  nullable?: boolean;
  enum?: unknown[];
  items?: { $ref?: string };
};

function schemaProperties(
  document: OpenAPIObject,
  name: string,
): Record<string, LooseProperty> {
  const schema = document.components?.schemas?.[name] as
    | { properties?: Record<string, LooseProperty> }
    | undefined;

  if (!schema?.properties) throw new Error(`Missing schema ${name}`);
  return schema.properties;
}

const REQUIRED_ENV: Record<string, string> = {
  NODE_ENV: 'test',
  DATABASE_URL:
    'postgresql://reservas:reservas@127.0.0.1:5432/reservas_test?schema=public',
  JWT_ACCESS_SECRET:
    'test-access-secret-0123456789-abcdefghijklmnopqrstuvwxyz',
  PII_HASH_SECRET: 'test-pii-secret-0123456789',
  LOG_LEVEL: 'silent',
};

/** Client sections expected on the shared and portal-only routes. */
const SHARED_ROUTES = [
  ['/api/v1/auth/login', 'post'],
  ['/api/v1/auth/refresh', 'post'],
  ['/api/v1/bookings', 'post'],
  ['/api/v1/me/bookings', 'get'],
  ['/api/v1/me/bookings/{id}/card-payment', 'post'],
  ['/api/v1/establishments/{establishmentId}/payments/recaudo', 'get'],
  ['/api/v1/establishments/{establishmentId}/booking-notices', 'get'],
  ['/api/v1/establishments/{establishmentId}/chat/thread', 'get'],
  ['/api/v1/me/bookings/{bookingId}/chat', 'get'],
] as const;

const PORTAL_ONLY_ROUTES = [
  ['/api/v1/me/establishments', 'post'],
  ['/api/v1/establishments/{id}/transfer-key', 'put'],
  ['/api/v1/establishments/{establishmentId}/day-close-notices', 'get'],
] as const;

/** Rutas que solo consume la app móvil: el cliente reserva desde el móvil. */
const MOBILE_ONLY_ROUTES = [['/api/v1/me/venues', 'get']] as const;

/** Catalogue permission enforced by Cerbos and published as `x-permission`. */
const EXPECTED_PERMISSIONS = [
  ['/api/v1/bookings', 'post', 'booking:create'],
  ['/api/v1/me/bookings', 'get', 'booking:read'],
  ['/api/v1/me/bookings/{id}/cancel', 'post', 'booking:cancel'],
  [
    '/api/v1/establishments/{establishmentId}/payments/recaudo',
    'get',
    'report:read',
  ],
  [
    '/api/v1/establishments/{establishmentId}/booking-notices',
    'get',
    'booking:read',
  ],
  [
    '/api/v1/establishments/{establishmentId}/day-close-notices',
    'get',
    'day:close',
  ],
  ['/api/v1/establishments/{establishmentId}/chat/thread', 'get', 'chat:read'],
  ['/api/v1/me/bookings/{bookingId}/chat', 'get', 'chat:read'],
  [
    '/api/v1/establishments/{id}/transfer-key',
    'put',
    'establishment:transfer-key',
  ],
  [
    '/api/v1/establishments/{establishmentId}/bookings/{bookingId}/payment-reminder',
    'post',
    'booking:manage',
  ],
] as const;

describe('Swagger contract sections', () => {
  let document: OpenAPIObject;
  let operations: DocumentedOperation[];
  const previousEnv = new Map<string, string | undefined>();

  // Este `beforeAll` carga la AppModule COMPLETA (todos los módulos, guards,
  // PDP y configuración) para poder construir el documento OpenAPI. En frío y
  // con la instrumentación de cobertura por encima, el import dinámico y el
  // `compile()` superan con holgura el timeout por defecto de 5 s; de ahí el
  // límite explícito de 30 s, solo para esta carga. No cambia ninguna
  // aserción: los `it` siguen con el timeout global del repo.
  beforeAll(async () => {
    for (const [key, value] of Object.entries(REQUIRED_ENV)) {
      previousEnv.set(key, process.env[key]);
      process.env[key] = value;
    }

    // Imported after the env is set: AppModule validates the configuration
    // when it is constructed, before any database connection is opened.
    const { AppModule } = await import('@/app.module');
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const app: INestApplication = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');

    // `finally`: si la construcción del documento falla, la app se cierra
    // igualmente y no queda un handle abierto que haga fallar la suite (ni
    // ensucie la instrumentación de cobertura).
    try {
      document = decorateDocument(
        SwaggerModule.createDocument(
          app,
          buildSwaggerConfig('http://localhost:3000'),
        ),
      );
      operations = documentedOperations(document);
    } finally {
      await app.close();
    }
  }, 30_000);

  afterAll(() => {
    for (const [key, value] of previousEnv) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  it('scans the whole documented contract', () => {
    expect(operations.length).toBeGreaterThanOrEqual(40);
  });

  it('declares Portal web first and App móvil right after it', () => {
    const names = (document.tags ?? []).map((tag) => tag.name);

    expect(names[0]).toBe(PORTAL_WEB_TAG);
    expect(names[1]).toBe(MOBILE_APP_TAG);
    expect(
      (document.tags ?? [])
        .filter((tag) =>
          (CLIENT_TAGS as readonly string[]).includes(tag.name),
        )
        .every((tag) => Boolean(tag.description)),
    ).toBe(true);
  });

  it('tags every client operation with a declared client section', () => {
    const declared = new Set((document.tags ?? []).map((tag) => tag.name));
    const untagged = operations
      .filter(({ path }) => !path.startsWith('/api/v1/webhooks/'))
      .filter(({ operation }) => clientTags(operation).length === 0)
      .map(({ method, path }) => `${method} ${path}`);

    expect(untagged).toEqual([]);

    const undeclared = operations
      .flatMap(({ operation }) => operation.tags ?? [])
      .filter((tag) => !declared.has(tag));

    expect([...new Set(undeclared)]).toEqual([]);
  });

  it('does not repeat tags on an operation', () => {
    const duplicated = operations
      .filter(({ operation }) => {
        const tags = operation.tags ?? [];

        return new Set(tags).size !== tags.length;
      })
      .map(({ method, path }) => `${method} ${path}`);

    expect(duplicated).toEqual([]);
  });

  it('marks shared routes with both client sections and portal routes with only Portal web', () => {
    for (const [path, method] of SHARED_ROUTES) {
      expect(
        clientTags(operationAt(document, path, method)).sort(),
      ).toEqual([...CLIENT_TAGS].sort());
    }

    for (const [path, method] of PORTAL_ONLY_ROUTES) {
      expect(clientTags(operationAt(document, path, method))).toEqual([
        PORTAL_WEB_TAG,
      ]);
    }
  });

  it('deja el feed de sedes del usuario solo en la sección móvil', () => {
    for (const [path, method] of MOBILE_ONLY_ROUTES) {
      expect(clientTags(operationAt(document, path, method))).toEqual([
        MOBILE_APP_TAG,
      ]);
    }
  });

  it('publica las calificaciones y el contrato del feed móvil en los esquemas', () => {
    for (const name of ['PublicVenueSummaryDto', 'PublicVenueDetailDto']) {
      const properties = schemaProperties(document, name);

      expect(properties.ratingAverage).toMatchObject({
        type: 'number',
        nullable: true,
      });
      expect(properties.ratingCount).toMatchObject({ type: 'integer' });
    }

    const summary = schemaProperties(document, 'PublicVenueSummaryDto');
    expect(summary.distanceKm).toMatchObject({
      type: 'number',
      nullable: true,
    });

    const feed = schemaProperties(document, 'MyVenueFeedDto');
    expect(feed.scope).toMatchObject({
      type: 'string',
      enum: ['nearby', 'city', 'all'],
    });
    expect(feed.residenceCity).toMatchObject({
      type: 'string',
      nullable: true,
    });
    expect(feed.radiusKm).toMatchObject({ type: 'number', nullable: true });
    expect(feed.items?.items?.$ref).toBe(
      '#/components/schemas/PublicVenueSummaryDto',
    );
    expect(feed.page).toMatchObject({ type: 'integer' });

    expect(
      responseSchemaRef(
        operationAt(document, '/api/v1/me/venues', 'get'),
        '200',
      ),
    ).toBe('#/components/schemas/MyVenueFeedDto');
  });

  it('publishes the Cerbos permission and the 403 it can return', () => {
    for (const [path, method, permission] of EXPECTED_PERMISSIONS) {
      const operation = operationAt(document, path, method);

      expect(operation['x-permission']).toBe(permission);
      expect(operation.responses['403']).toBeDefined();
    }
  });

  it('documents 401 for every operation that reads credentials and 403 wherever a permission is enforced', () => {
    const missing = operations.flatMap(({ method, path, operation }) => {
      const loose = operation as LooseOperation;
      const secured =
        Array.isArray(loose.security) && loose.security.length > 0;
      const problems: string[] = [];

      if (secured && !operation.responses['401']) {
        problems.push(`${method} ${path} -> 401`);
      }
      if (loose['x-permission'] && !operation.responses['403']) {
        problems.push(`${method} ${path} -> 403`);
      }

      return problems;
    });

    expect(missing).toEqual([]);
  });

  it('offers cash, transfer and card examples with mandatory payment for both booking entry points', () => {
    const cases = [
      ['/api/v1/bookings', 'CreateBookingDto'],
      ['/api/v1/establishments/{establishmentId}/bookings', 'CreateTenantBookingDto'],
    ] as const;

    for (const [path, schemaName] of cases) {
      const operation = operationAt(document, path, 'post');
      const schema = document.components?.schemas?.[schemaName] as
        | { required?: string[] }
        | undefined;

      expect(requestExampleKeys(operation)).toEqual([
        'card',
        'cash',
        'transfer',
      ]);
      expect(bodyRef(operation)).toBe(schemaName);
      expect(schema?.required).toEqual(
        expect.arrayContaining(['spaceId', 'paymentMethod', 'startsAt', 'endsAt']),
      );
    }
  });

  it('includes cancelled bookings in the recaudo contract and example', () => {
    const operation = operationAt(
      document,
      '/api/v1/establishments/{establishmentId}/payments/recaudo',
      'get',
    );
    const example = responseBody(operation, '200') as
      | {
          cancelledInRange?: unknown;
          movements?: Array<{ status?: string; cancelledAt?: string | null }>;
        }
      | undefined;

    expect(example?.cancelledInRange).toBeDefined();
    expect(
      example?.movements?.some(
        (movement) =>
          movement.status === 'cancelled' && Boolean(movement.cancelledAt),
      ),
    ).toBe(true);
  });

  it('requires the transfer key in the owner onboarding and keeps it portal-only', () => {
    const operation = operationAt(document, '/api/v1/me/establishments', 'post');
    const schemaName = bodyRef(operation);
    const schema = document.components?.schemas?.[schemaName] as
      | { required?: string[] }
      | undefined;

    expect(schemaName).toBe('CreateMyEstablishmentDto');
    expect(schema?.required).toEqual(expect.arrayContaining(['transferKey']));

    const example = (
      operation.requestBody as
        | {
            content?: Record<
              string,
              {
                examples?: Record<
                  string,
                  { value?: Record<string, unknown> }
                >;
              }
            >;
          }
        | undefined
    )?.content?.['application/json']?.examples?.alta?.value;

    expect(example?.transferKey).toEqual(expect.any(String));
  });

  it('documents the booking notice with recipient, link and original payment method', () => {
    const operation = operationAt(
      document,
      '/api/v1/establishments/{establishmentId}/booking-notices',
      'get',
    );
    const example = responseBody(operation, '200') as
      | Array<{
          bookingId?: string;
          paymentMethod?: string;
          recipient?: { role?: string; status?: string };
        }>
      | undefined;

    expect(example).toHaveLength(1);
    expect(example?.[0]?.bookingId).toEqual(expect.any(String));
    expect(example?.[0]?.paymentMethod).toEqual(
      expect.stringMatching(/^(cash|transfer|card)$/),
    );
    expect(example?.[0]?.recipient?.role).toEqual(
      expect.stringMatching(/^(staff|owner)$/),
    );
  });

  it('documents the day-close notice with date, amount summary and exact close link', () => {
    const operation = operationAt(
      document,
      '/api/v1/establishments/{establishmentId}/day-close-notices',
      'get',
    );
    const example = responseBody(operation, '200') as
      | {
          items?: Array<{
            id?: string;
            date?: string;
            establishmentId?: string;
            title?: string;
            body?: string;
            url?: string;
            createdAt?: string;
          }>;
        }
      | undefined;
    const item = example?.items?.[0];

    expect(example?.items).toHaveLength(1);
    expect(Object.keys(item ?? {}).sort()).toEqual([
      'body',
      'createdAt',
      'date',
      'establishmentId',
      'id',
      'title',
      'url',
    ]);
    expect(item?.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(item?.body).toContain('reservas');
    expect(item?.url).toBe(
      `/establecimientos/${item?.establishmentId}/cierres/${item?.date}`,
    );
  });
});
