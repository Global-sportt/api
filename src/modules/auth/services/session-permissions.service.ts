import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { MembershipStatus, PermissionScope } from '@prisma/client';
import {
  PermissionResolver,
  type SessionRole,
} from '@/common/authz/permission-resolver.service';

export interface PermissionsSnapshot {
  version: string;
  establishmentId: string | null;
  role: SessionRole;
  membershipStatus: MembershipStatus | null;
  isPlatformAdmin: boolean;
  permissions: Record<string, PermissionScope>;
}

/**
 * Proyección de permisos para clientes.
 *
 * No es una decisión de Cerbos: es el mismo mapa que el resolver entrega al
 * PDP, con un hash estable del contenido. La identidad del usuario no entra en
 * el hash ni en el cuerpo, así que un 304 nunca puede reutilizar el cuerpo de
 * otra sesión con otro contenido.
 */
@Injectable()
export class SessionPermissionsService {
  constructor(private readonly permissions: PermissionResolver) {}

  async getSnapshot(
    userId: string,
    establishmentId?: string,
  ): Promise<PermissionsSnapshot> {
    const resolved = await this.permissions.resolve(userId, establishmentId);

    const permissions = sortPermissions(resolved.permissions);
    const meta = {
      establishmentId: resolved.establishmentId ?? null,
      role: resolved.role,
      membershipStatus: resolved.membershipStatus ?? null,
      isPlatformAdmin: resolved.isPlatformAdmin,
    } satisfies Omit<PermissionsSnapshot, 'version' | 'permissions'>;

    const hash = createHash('sha256')
      .update(
        JSON.stringify({
          ...meta,
          permissions: Object.entries(permissions),
        }),
      )
      .digest('hex');

    return {
      version: `sha256:${hash}`,
      ...meta,
      permissions,
    };
  }
}

function sortPermissions(
  permissions: Record<string, PermissionScope>,
): Record<string, PermissionScope> {
  return Object.fromEntries(
    Object.entries(permissions).sort(([left], [right]) =>
      left.localeCompare(right),
    ),
  );
}
