import { PermissionScope } from '@prisma/client';
import type {
  PermissionResolver,
} from '@/common/authz/permission-resolver.service';
import {
  SessionPermissionsService,
} from '@/modules/auth/services/session-permissions.service';

function makeService(
  resolved: Awaited<ReturnType<PermissionResolver['resolve']>>,
): SessionPermissionsService {
  return new SessionPermissionsService({
    resolve: jest.fn(async () => resolved),
  } as unknown as PermissionResolver);
}

const base = {
  userId: 'user-1',
  permissions: {
    'booking:read': PermissionScope.establishment,
    'report:read': PermissionScope.establishment,
  },
  role: 'owner' as const,
  establishmentId: 'E1',
  membershipStatus: 'active' as const,
  isPlatformAdmin: false,
};

describe('SessionPermissionsService', () => {
  it('proyecta el mapa y calcula un hash estable y ordenado', async () => {
    const service = makeService(base);
    const first = await service.getSnapshot('user-1', 'E1');
    const second = await service.getSnapshot('user-1', 'E1');

    expect(first.version).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(second.version).toBe(first.version);
    expect(Object.keys(first.permissions)).toEqual([
      'booking:read',
      'report:read',
    ]);
    expect(first).not.toHaveProperty('userId');
    expect(JSON.stringify(first)).not.toContain('user-1');
  });

  it('cambia el hash cuando cambia el rol, el estado o un permiso', async () => {
    const service = makeService(base);
    const original = await service.getSnapshot('user-1', 'E1');

    const staff = await makeService({ ...base, role: 'staff' }).getSnapshot(
      'user-1',
      'E1',
    );
    const suspended = await makeService({
      ...base,
      membershipStatus: 'suspended',
    }).getSnapshot('user-1', 'E1');
    const extra = await makeService({
      ...base,
      permissions: {
        ...base.permissions,
        'space:create': PermissionScope.establishment,
      },
    }).getSnapshot('user-1', 'E1');

    expect(staff.version).not.toBe(original.version);
    expect(suspended.version).not.toBe(original.version);
    expect(extra.version).not.toBe(original.version);
    expect(extra.permissions['space:create']).toBe(
      PermissionScope.establishment,
    );
  });

  it('no confunde dos usuarios con el mismo contenido', async () => {
    const service = makeService(base);
    const first = await service.getSnapshot('user-1', 'E1');
    const second = await service.getSnapshot('user-2', 'E1');

    expect(second).toEqual(first);
  });
});
