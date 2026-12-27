import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type { AppError } from '@/common/errors/app-error';
import type { AppLogger } from '@/common/logging/app-logger.service';
import type {
  CapabilityResolver,
} from '@/common/plans/capability-resolver.service';
import { PlanCapabilityGuard } from '@/common/plans/plan-capability.guard';
import {
  RequiresCapability,
} from '@/common/plans/requires-capability.decorator';
import type { PrismaService } from '@/prisma/prisma.service';
import { BASIC_PLAN_NAME, BOOKING_ID, FREE_PLAN_NAME, OTHER_PLANS_ESTABLISHMENT_ID, PLANS_ESTABLISHMENT_ID, PREMIUM_PLAN_NAME } from '../mocks/common-fixtures';


const ESTABLISHMENT_ID = PLANS_ESTABLISHMENT_ID;

class CapabilityController {
  @RequiresCapability('eventos.gestionar')
  create(): void {}

  plain(): void {}
}

type ResolverMock = { resolve: jest.Mock };

type PrismaMock = {
  booking: { findUnique: jest.Mock };
  call: { findUnique: jest.Mock };
  news: { findUnique: jest.Mock };
};

function buildPrisma(): PrismaMock {
  return {
    booking: { findUnique: jest.fn().mockResolvedValue(null) },
    call: { findUnique: jest.fn().mockResolvedValue(null) },
    news: { findUnique: jest.fn().mockResolvedValue(null) },
  };
}

function buildGuard(resolver: ResolverMock, prisma: PrismaMock = buildPrisma()) {
  const logger = { raw: { info: jest.fn() } };
  const guard = new PlanCapabilityGuard(
    new Reflector(),
    resolver as unknown as CapabilityResolver,
    logger as unknown as AppLogger,
    prisma as unknown as PrismaService,
  );

  return { guard, logger, prisma };
}

function buildContext(
  handler: (...args: unknown[]) => unknown,
  request: Partial<Request> & Record<string, unknown>,
): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => handler,
    getClass: () => CapabilityController,
  } as unknown as ExecutionContext;
}

function requestWith(
  overrides: Partial<Request> & Record<string, unknown> = {},
): Partial<Request> & Record<string, unknown> {
  return {
    id: 'req-1',
    principal: { userId: 'user-1', sessionId: 'session-1', client: 'web' },
    params: {},
    query: {},
    ...overrides,
  };
}

async function expectAppError(
  promise: Promise<unknown>,
  code: string,
  status: number,
): Promise<AppError> {
  const error = await promise.catch((caught: unknown) => caught);

  expect(error).toMatchObject({ code });
  expect((error as AppError).getStatus()).toBe(status);

  return error as AppError;
}

describe('PlanCapabilityGuard', () => {
  it('no consulta el plan cuando la ruta no declara capacidad', async () => {
    const resolver: ResolverMock = { resolve: jest.fn() };
    const { guard } = buildGuard(resolver);

    await expect(
      guard.canActivate(
        buildContext(
          CapabilityController.prototype.plain,
          requestWith({ params: { establishmentId: ESTABLISHMENT_ID } }),
        ),
      ),
    ).resolves.toBe(true);
    expect(resolver.resolve).not.toHaveBeenCalled();
  });

  it('responde 401 sin principal', async () => {
    const resolver: ResolverMock = { resolve: jest.fn() };
    const { guard } = buildGuard(resolver);

    await expectAppError(
      guard.canActivate(
        buildContext(
          CapabilityController.prototype.create,
          requestWith({
            principal: undefined,
            params: { establishmentId: ESTABLISHMENT_ID },
          }),
        ),
      ),
      'UNAUTHENTICATED',
      401,
    );
    expect(resolver.resolve).not.toHaveBeenCalled();
  });

  it('falla cerrado cuando la ruta paga no trae establecimiento', async () => {
    const resolver: ResolverMock = { resolve: jest.fn() };
    const { guard } = buildGuard(resolver);

    await expectAppError(
      guard.canActivate(
        buildContext(CapabilityController.prototype.create, requestWith()),
      ),
      'CAPABILITY_DENIED',
      403,
    );
    expect(resolver.resolve).not.toHaveBeenCalled();
  });

  it('rechaza un establishmentId que no es UUID', async () => {
    const resolver: ResolverMock = { resolve: jest.fn() };
    const { guard } = buildGuard(resolver);

    await expectAppError(
      guard.canActivate(
        buildContext(
          CapabilityController.prototype.create,
          requestWith({ params: { establishmentId: 'sede-1' } }),
        ),
      ),
      'CAPABILITY_DENIED',
      403,
    );
  });

  it('permite cuando el plan incluye la capacidad y audita el plan', async () => {
    const resolver: ResolverMock = {
      resolve: jest.fn().mockResolvedValue({
        establishmentId: ESTABLISHMENT_ID,
        plan: { id: 'basic', name: BASIC_PLAN_NAME },
        capabilities: ['eventos.gestionar'],
      }),
    };
    const { guard, logger } = buildGuard(resolver);

    await expect(
      guard.canActivate(
        buildContext(
          CapabilityController.prototype.create,
          requestWith({ params: { establishmentId: ESTABLISHMENT_ID } }),
        ),
      ),
    ).resolves.toBe(true);
    expect(logger.raw.info).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'plan.capability.decision',
        decision: 'allow',
        capability: 'eventos.gestionar',
        planId: 'basic',
        establishmentId: ESTABLISHMENT_ID,
      }),
      'plan_capability_decision',
    );
  });

  it('responde 403 y no deja pasar cuando el plan no incluye la capacidad', async () => {
    const resolver: ResolverMock = {
      resolve: jest.fn().mockResolvedValue({
        establishmentId: ESTABLISHMENT_ID,
        plan: { id: 'free', name: FREE_PLAN_NAME },
        capabilities: [],
      }),
    };
    const { guard, logger } = buildGuard(resolver);

    await expectAppError(
      guard.canActivate(
        buildContext(
          CapabilityController.prototype.create,
          requestWith({ params: { establishmentId: ESTABLISHMENT_ID } }),
        ),
      ),
      'CAPABILITY_DENIED',
      403,
    );
    expect(logger.raw.info).toHaveBeenCalledWith(
      expect.objectContaining({
        decision: 'deny',
        capability: 'eventos.gestionar',
        planId: 'free',
      }),
      'plan_capability_decision',
    );
  });

  it('no da bypass al Maestro: la capacidad es del establecimiento', async () => {
    const resolver: ResolverMock = {
      resolve: jest.fn().mockResolvedValue({
        establishmentId: ESTABLISHMENT_ID,
        plan: { id: 'free', name: FREE_PLAN_NAME },
        capabilities: [],
      }),
    };
    const { guard } = buildGuard(resolver);

    await expectAppError(
      guard.canActivate(
        buildContext(
          CapabilityController.prototype.create,
          requestWith({
            principal: { userId: 'admin-1', sessionId: 'session-2', client: 'web' },
            params: { establishmentId: ESTABLISHMENT_ID },
          }),
        ),
      ),
      'CAPABILITY_DENIED',
      403,
    );
  });

  it('lee el establecimiento de la query cuando la ruta no lo trae en el path', async () => {
    const resolver: ResolverMock = {
      resolve: jest.fn().mockResolvedValue({
        establishmentId: ESTABLISHMENT_ID,
        plan: { id: 'premium', name: PREMIUM_PLAN_NAME },
        capabilities: ['eventos.gestionar'],
      }),
    };
    const { guard } = buildGuard(resolver);

    await guard.canActivate(
      buildContext(
        CapabilityController.prototype.create,
        requestWith({ query: { establishmentId: ESTABLISHMENT_ID } }),
      ),
    );

    expect(resolver.resolve).toHaveBeenCalledWith(ESTABLISHMENT_ID);
  });

  it('resuelve la sede desde la reserva en las rutas de jugador', async () => {
    const resolver: ResolverMock = {
      resolve: jest.fn().mockResolvedValue({
        establishmentId: ESTABLISHMENT_ID,
        plan: { id: 'premium', name: PREMIUM_PLAN_NAME },
        capabilities: ['eventos.gestionar'],
      }),
    };
    const prisma = buildPrisma();
    prisma.booking.findUnique.mockResolvedValue({
      establishmentId: ESTABLISHMENT_ID,
    });
    const { guard } = buildGuard(resolver, prisma);

    await guard.canActivate(
      buildContext(
        CapabilityController.prototype.create,
        requestWith({
          params: { bookingId: BOOKING_ID },
        }),
      ),
    );

    expect(prisma.booking.findUnique).toHaveBeenCalledWith({
      where: { id: BOOKING_ID },
      select: { establishmentId: true },
    });
    expect(resolver.resolve).toHaveBeenCalledWith(ESTABLISHMENT_ID);
  });

  it('la sede de la reserva manda sobre un establishmentId de query', async () => {
    const resolver: ResolverMock = {
      resolve: jest.fn().mockResolvedValue({
        establishmentId: ESTABLISHMENT_ID,
        plan: { id: 'free', name: FREE_PLAN_NAME },
        capabilities: [],
      }),
    };
    const prisma = buildPrisma();
    const otherEstablishmentId = OTHER_PLANS_ESTABLISHMENT_ID;
    prisma.booking.findUnique.mockResolvedValue({
      establishmentId: ESTABLISHMENT_ID,
    });
    const { guard } = buildGuard(resolver, prisma);

    await expectAppError(
      guard.canActivate(
        buildContext(
          CapabilityController.prototype.create,
          requestWith({
            params: { bookingId: BOOKING_ID },
            query: { establishmentId: otherEstablishmentId },
          }),
        ),
      ),
      'CAPABILITY_DENIED',
      403,
    );

    // El plan que decide es el de la sede de la reserva, no el de la query.
    expect(resolver.resolve).toHaveBeenCalledWith(ESTABLISHMENT_ID);
    expect(resolver.resolve).not.toHaveBeenCalledWith(otherEstablishmentId);
  });

  it('no cae a la query cuando la reserva del path no existe', async () => {
    const resolver: ResolverMock = { resolve: jest.fn() };
    const prisma = buildPrisma();
    const { guard } = buildGuard(resolver, prisma);

    await expectAppError(
      guard.canActivate(
        buildContext(
          CapabilityController.prototype.create,
          requestWith({
            params: { bookingId: BOOKING_ID },
            query: { establishmentId: ESTABLISHMENT_ID },
          }),
        ),
      ),
      'CAPABILITY_DENIED',
      403,
    );
    expect(resolver.resolve).not.toHaveBeenCalled();
  });

  it('deniega si la reserva del path no existe', async () => {
    const resolver: ResolverMock = { resolve: jest.fn() };
    const prisma = buildPrisma();
    const { guard } = buildGuard(resolver, prisma);

    await expectAppError(
      guard.canActivate(
        buildContext(
          CapabilityController.prototype.create,
          requestWith({
            params: { bookingId: BOOKING_ID },
          }),
        ),
      ),
      'CAPABILITY_DENIED',
      403,
    );
    expect(resolver.resolve).not.toHaveBeenCalled();
  });
});
