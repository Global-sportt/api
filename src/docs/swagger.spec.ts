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
import { buildSwaggerConfig } from './swagger';
import {
  CLIENT_TAGS,
  MOBILE_APP_TAG,
  PORTAL_WEB_TAG,
} from './swagger-tags';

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

function documentedOperations(
  document: OpenAPIObject,
): DocumentedOperation[] {
  return Object.entries(document.paths).flatMap(([path, item]) =>
    HTTP_METHODS.flatMap((method) => {
      const operation = item[method];

      return operation
        ? [{ method: method.toUpperCase(), path, operation }]
        : [];
    }),
  );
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

describe('Swagger contract sections', () => {
  let document: OpenAPIObject;
  let operations: DocumentedOperation[];
  const previousEnv = new Map<string, string | undefined>();

  beforeAll(async () => {
    for (const [key, value] of Object.entries(REQUIRED_ENV)) {
      previousEnv.set(key, process.env[key]);
      process.env[key] = value;
    }

    // Imported after the env is set: AppModule validates the configuration
    // when it is constructed, before any database connection is opened.
    const { AppModule } = await import('../app.module');
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const app: INestApplication = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');

    document = SwaggerModule.createDocument(
      app,
      buildSwaggerConfig('http://localhost:3000'),
    );
    operations = documentedOperations(document);

    await app.close();
  });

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

  it('tags every operation with a client section', () => {
    const untagged = operations
      .filter(
        ({ operation }) =>
          !operation.tags?.some((tag) =>
            (CLIENT_TAGS as readonly string[]).includes(tag),
          ),
      )
      .map(
        ({ method, path, operation }) =>
          `${method} ${path} -> ${JSON.stringify(operation.tags ?? [])}`,
      );

    expect(untagged).toEqual([]);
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

  it('declares Portal web first and App móvil right after it', () => {
    const names = (document.tags ?? []).map((tag) => tag.name);

    expect(names[0]).toBe(PORTAL_WEB_TAG);
    expect(names[1]).toBe(MOBILE_APP_TAG);
  });

  it('uses both client sections and describes them', () => {
    const clientTags = (document.tags ?? []).filter((tag) =>
      (CLIENT_TAGS as readonly string[]).includes(tag.name),
    );
    const used = new Set(
      operations.flatMap(({ operation }) => operation.tags ?? []),
    );

    expect(clientTags).toHaveLength(CLIENT_TAGS.length);
    expect(clientTags.every((tag) => Boolean(tag.description))).toBe(true);
    expect(used.has(PORTAL_WEB_TAG)).toBe(true);
    expect(used.has(MOBILE_APP_TAG)).toBe(true);
  });

  it('declares every tag used by an operation', () => {
    const declared = new Set((document.tags ?? []).map((tag) => tag.name));
    const undeclared = operations
      .flatMap(({ operation }) => operation.tags ?? [])
      .filter((tag) => !declared.has(tag));

    expect([...new Set(undeclared)]).toEqual([]);
  });
});
