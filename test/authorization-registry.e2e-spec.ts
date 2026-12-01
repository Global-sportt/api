import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { AppModule } from '@/app.module';
import {
  RoutePolicyRegistry,
  type RegisteredRoute,
} from '@/common/authz/route-policy.registry';

jest.setTimeout(60_000);

interface RouteExpectation {
  key: string;
  policy: RegisteredRoute['policy'];
  permission?: string;
}

const REGISTRY_EXPECTATIONS: readonly RouteExpectation[] = [
  { key: 'GET /me/establishments', policy: 'authenticated-only' },
  { key: 'GET /auth/me', policy: 'authenticated-only' },
  { key: 'POST /auth/logout-all', policy: 'authenticated-only' },
  { key: 'POST /auth/password/change', policy: 'authenticated-only' },
  { key: 'GET /admin/users', policy: 'authorize', permission: 'user:read' },
  {
    key: 'POST /admin/users/:userId/password',
    policy: 'authorize',
    permission: 'user:reset-password',
  },
  { key: 'POST /bookings', policy: 'authorize', permission: 'booking:create' },
  {
    key: 'POST /establishments/:establishmentId/bookings/:bookingId/approve',
    policy: 'authorize',
    permission: 'booking:confirm',
  },
  {
    key: 'POST /establishments/:establishmentId/bookings/:bookingId/deny',
    policy: 'authorize',
    permission: 'booking:cancel',
  },
  {
    key: 'PATCH /admin/establishments/:id/status',
    policy: 'authorize',
    permission: 'establishment:suspend',
  },
  {
    key: 'PATCH /admin/users/:userId/status',
    policy: 'authorize',
    permission: 'user:block',
  },
  {
    key: 'PATCH /establishments/:establishmentId/memberships/:membershipId/user-status',
    policy: 'authenticated-only',
  },
  {
    key: 'GET /establishments/:id/spaces',
    policy: 'authorize',
    permission: 'space:read',
  },
  {
    key: 'GET /establishments/:establishmentId/customers',
    policy: 'authorize',
    permission: 'report:read',
  },
  {
    key: 'POST /establishments/:id/spaces',
    policy: 'authorize',
    permission: 'space:create',
  },
  {
    key: 'PATCH /establishments/:id/spaces/:spaceId',
    policy: 'authorize',
    permission: 'space:update',
  },
  {
    key: 'GET /establishments/:establishmentId/spaces/:spaceId/operating-hours',
    policy: 'authorize',
    permission: 'schedule:read',
  },
  {
    key: 'PUT /establishments/:establishmentId/spaces/:spaceId/operating-hours',
    policy: 'authorize',
    permission: 'schedule:manage',
  },
  {
    key: 'GET /establishments/:establishmentId/spaces/:spaceId/schedule-exceptions',
    policy: 'authorize',
    permission: 'schedule:read',
  },
  {
    key: 'PUT /establishments/:establishmentId/spaces/:spaceId/schedule-exceptions/:date',
    policy: 'authorize',
    permission: 'schedule:manage',
  },
  {
    key: 'DELETE /establishments/:establishmentId/spaces/:spaceId/schedule-exceptions/:date',
    policy: 'authorize',
    permission: 'schedule:manage',
  },
  {
    key: 'PATCH /establishments/:id',
    policy: 'authorize',
    permission: 'establishment:update',
  },
  { key: 'GET /public/establishments/:slug', policy: 'public' },
  { key: 'GET /health/ready', policy: 'public' },
];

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

    for (const expectation of REGISTRY_EXPECTATIONS) {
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