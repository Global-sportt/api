import { AppError } from '@/common/errors/app-error';
import type {
  CapabilityResolver,
} from '@/common/plans/capability-resolver.service';
import type { CapabilityCode } from '@/common/plans/capabilities';
import {
  EVENT_GESTIONAR_CAPABILITY,
} from '@/modules/eventos/event-capability.port';
import {
  PlanEventCapabilityAdapter,
} from '@/modules/eventos/plan-event-capability.adapter';
import { PLAN_ESTABLISHMENT_ID, PLAN_NAME } from './mocks/event-fixtures';


const ESTABLISHMENT_ID = PLAN_ESTABLISHMENT_ID;

function buildResolver(capabilities: CapabilityCode[]) {
  const resolve = jest.fn().mockResolvedValue({
    establishmentId: ESTABLISHMENT_ID,
    plan: { id: capabilities.length ? 'basic' : 'free', name: PLAN_NAME },
    capabilities,
  });
  return { resolve, resolver: { resolve } as unknown as CapabilityResolver };
}

describe('PlanEventCapabilityAdapter', () => {
  it('resuelve la capacidad contra la sede real del puerto', async () => {
    const { resolver, resolve } = buildResolver([EVENT_GESTIONAR_CAPABILITY]);
    const adapter = new PlanEventCapabilityAdapter(resolver);

    await adapter.assertCapability({
      actorId: 'actor-1',
      establishmentId: ESTABLISHMENT_ID,
      capability: EVENT_GESTIONAR_CAPABILITY,
    });

    expect(resolve).toHaveBeenCalledWith(ESTABLISHMENT_ID);
  });

  it('rechaza con 403 CAPABILITY_DENIED una sede sin la capacidad', async () => {
    const { resolver } = buildResolver([]);
    const adapter = new PlanEventCapabilityAdapter(resolver);

    await expect(
      adapter.assertCapability({
        actorId: 'actor-1',
        establishmentId: ESTABLISHMENT_ID,
        capability: EVENT_GESTIONAR_CAPABILITY,
      }),
    ).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
  });

  it('no hay fallback permisivo: sin planes ni beneficios también deniega', async () => {
    const resolver = {
      resolve: jest.fn().mockRejectedValue(
        new AppError(404, 'ESTABLISHMENT_NOT_FOUND', 'La sede no existe.'),
      ),
    } as unknown as CapabilityResolver;
    const adapter = new PlanEventCapabilityAdapter(resolver);

    await expect(
      adapter.assertCapability({
        actorId: 'actor-1',
        establishmentId: ESTABLISHMENT_ID,
        capability: EVENT_GESTIONAR_CAPABILITY,
      }),
    ).rejects.toMatchObject({ code: 'ESTABLISHMENT_NOT_FOUND' });
  });
});
