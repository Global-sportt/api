import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { AppModule } from '@/app.module';
import {
  RoutePolicyRegistry,
  type RegisteredRoute,
} from '@/common/authz/route-policy.registry';
import registryExpectations from './fixtures/authorization-registry-routes.json';

jest.setTimeout(60_000);

type RouteExpectation = (typeof registryExpectations)[number] & {
  policy: RegisteredRoute['policy'];
};

describe('Authorization route registry (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('valida las rutas reales descubiertas desde AppModule', () => {
    const registry = app.get(RoutePolicyRegistry);
    const routes = registry.validate();
    const byRoute = new Map(
      routes.map((route) => [
        `${route.httpMethod} ${route.path}`,
        route,
      ]),
    );

    expect(routes.length).toBeGreaterThan(10);
    for (const expectation of registryExpectations as RouteExpectation[]) {
      expectRoute(
        byRoute,
        expectation.key,
        expectation.policy,
        expectation.permission,
      );
    }

  });
});

function expectRoute(
  routes: Map<string, RegisteredRoute>,
  key: string,
  policy: RegisteredRoute['policy'],
  permission?: string,
): void {
  const route = routes.get(key);
  expect(route).toBeDefined();
  expect(route).toMatchObject({
    policy,
    ...(permission ? { permission } : {}),
  });
}