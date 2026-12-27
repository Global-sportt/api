import { MembershipStatus, PermissionScope } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import type {
  PermissionResolver,
} from '@/common/authz/permission-resolver.service';
import type {
  EventCapabilityPort,
} from '@/modules/eventos/event-capability.port';
import {
  EVENT_GESTIONAR_CAPABILITY,
} from '@/modules/eventos/event-capability.port';
import {
  EventVenueAccessService,
} from '@/modules/eventos/event-venue-access.service';
import { EVENTOS_MANAGE_PERMISSION } from '@/modules/eventos/event-venue-scope';
import { UUID_1111, UUID_2222 } from './mocks/event-fixtures';


const ACTOR_ID = UUID_1111;
const ESTABLISHMENT_ID = UUID_2222;

function resolved(overrides: Record<string, unknown> = {}) {
  return {
    userId: ACTOR_ID,
    permissions: { [EVENTOS_MANAGE_PERMISSION]: PermissionScope.establishment },
    role: 'owner',
    membershipStatus: MembershipStatus.active,
    isPlatformAdmin: false,
    ...overrides,
  };
}

function buildService() {
  const permissions = { resolve: jest.fn() };
  const capabilities = { assertCapability: jest.fn() };

  return {
    service: new EventVenueAccessService(
      permissions as unknown as PermissionResolver,
      capabilities as unknown as EventCapabilityPort,
    ),
    permissions,
    capabilities,
  };
}

describe('EventVenueAccessService', () => {
  it('permite gestionar con membresía activa y eventos:manage de sede', async () => {
    const { service, permissions, capabilities } = buildService();
    permissions.resolve.mockResolvedValue(resolved());

    await service.assertManages(ACTOR_ID, ESTABLISHMENT_ID);

    expect(permissions.resolve).toHaveBeenCalledWith(ACTOR_ID, ESTABLISHMENT_ID);
    expect(capabilities.assertCapability).toHaveBeenCalledWith({
      actorId: ACTOR_ID,
      establishmentId: ESTABLISHMENT_ID,
      capability: EVENT_GESTIONAR_CAPABILITY,
    });
    await expect(service.manages(ACTOR_ID, ESTABLISHMENT_ID)).resolves.toBe(true);
  });

  it('rechaza una membresía que no está activa', async () => {
    const { service, permissions, capabilities } = buildService();
    permissions.resolve.mockResolvedValue(
      resolved({ membershipStatus: MembershipStatus.suspended }),
    );

    await expect(
      service.assertManages(ACTOR_ID, ESTABLISHMENT_ID),
    ).rejects.toMatchObject({ code: 'VENUE_FORBIDDEN', status: 403 });
    expect(capabilities.assertCapability).not.toHaveBeenCalled();
    await expect(service.manages(ACTOR_ID, ESTABLISHMENT_ID)).resolves.toBe(false);
  });

  it('rechaza el alcance own y la falta del permiso', async () => {
    const { service, permissions } = buildService();

    permissions.resolve.mockResolvedValue(
      resolved({ permissions: { [EVENTOS_MANAGE_PERMISSION]: PermissionScope.own } }),
    );
    await expect(
      service.assertManages(ACTOR_ID, ESTABLISHMENT_ID),
    ).rejects.toMatchObject({ code: 'VENUE_FORBIDDEN' });

    permissions.resolve.mockResolvedValue(resolved({ permissions: {} }));
    await expect(
      service.assertManages(ACTOR_ID, ESTABLISHMENT_ID),
    ).rejects.toMatchObject({ code: 'VENUE_FORBIDDEN' });
  });

  it('deja pasar al platform admin sin mirar la membresía de la sede', async () => {
    const { service, permissions, capabilities } = buildService();
    permissions.resolve.mockResolvedValue(
      resolved({
        isPlatformAdmin: true,
        membershipStatus: undefined,
        permissions: {},
      }),
    );

    await service.assertManages(ACTOR_ID, ESTABLISHMENT_ID);

    expect(capabilities.assertCapability).toHaveBeenCalled();
  });

  it('propaga el rechazo de la capacidad eventos.gestionar', async () => {
    const { service, permissions, capabilities } = buildService();
    permissions.resolve.mockResolvedValue(resolved());
    capabilities.assertCapability.mockRejectedValue(
      new AppError(403, 'CAPABILITY_DENIED', 'El plan no incluye eventos.'),
    );

    await expect(
      service.assertManages(ACTOR_ID, ESTABLISHMENT_ID),
    ).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
    await expect(service.manages(ACTOR_ID, ESTABLISHMENT_ID)).resolves.toBe(false);
  });
});
