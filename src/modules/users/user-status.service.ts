import { Inject, Injectable } from '@nestjs/common';
import { MembershipStatus, Prisma, UserStatus } from '@prisma/client';
import {
  AUTHZ_PERMISSION_RESOLVER,
  AUTHORIZATION_SERVICE,
  type AuthorizationService,
  type AuthorizedPrincipal,
  type PermissionResolver,
} from '../../common/authz/authorization.types';
import {
  OWNER_GROUP_SLUG,
  STAFF_GROUP_SLUG,
} from '../../common/authz/permissions';
import { AppError } from '../../common/errors/app-error';
import { AppLogger } from '../../common/logging/app-logger.service';
import type { TenantRequestContext } from '../../common/types/express';
import { PrismaService } from '../../prisma/prisma.service';
import {
  USER_BLOCK_STATUSES,
  type UserBlockStatus,
} from './dto/update-user-status.dto';

const userStatusSelect = {
  id: true,
  email: true,
  status: true,
  profile: { select: { displayName: true } },
} satisfies Prisma.UserSelect;

const membershipStatusSelect = {
  id: true,
  userId: true,
  establishmentId: true,
  status: true,
  groups: {
    select: {
      group: { select: { slug: true } },
    },
  },
  user: {
    select: {
      id: true,
      email: true,
      status: true,
      profile: { select: { displayName: true } },
    },
  },
} satisfies Prisma.MembershipSelect;

type UserStatusRow = Prisma.UserGetPayload<{
  select: typeof userStatusSelect;
}>;

type MembershipStatusRow = Prisma.MembershipGetPayload<{
  select: typeof membershipStatusSelect;
}>;

export interface UserStatusSummary {
  id: string;
  email: string;
  displayName: string | null;
  status: UserStatus;
}

export interface MembershipUserStatusSummary {
  membershipId: string;
  userId: string;
  status: UserStatus;
}

/**
 * Bloqueo y reactivación de cuentas (`user:block`).
 *
 * El bloqueo es global (`users.status`), pero el alcance del dueño es local:
 * solo puede bloquear membresías `staff` activas de su establecimiento, nunca
 * a un `owner` —ni al de su sede ni al de otra—, porque la suspensión de la
 * cuenta lo afectaría en toda la plataforma.
 *
 * La suspensión revoca las sesiones y refresh tokens del usuario dentro de la
 * misma transacción que escribe el estado: no queda una ventana en la que el
 * refresh siga vivo. `AuthService.login` y `SessionService.refresh` ya
 * rechazan a un usuario no activo con 403 `ACCOUNT_SUSPENDED`.
 */
@Injectable()
export class UserStatusService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly logger: AppLogger,
    @Inject(AUTHORIZATION_SERVICE)
    private readonly authorization: AuthorizationService,
    @Inject(AUTHZ_PERMISSION_RESOLVER)
    private readonly permissions: PermissionResolver,
  ) {}

  private async authorizeBlock(
    principal: AuthorizedPrincipal,
    establishmentId: string,
    targetUserId: string,
    targetIsOwner: boolean,
    targetIsStaff: boolean,
  ): Promise<boolean> {
    const resource = {
      id: targetUserId,
      establishmentId,
      targetIsOwner,
      targetIsStaff,
    };

    if (typeof this.authorization.decide === 'function') {
      const decision = await this.authorization.decide(
        principal,
        'user',
        'block',
        resource,
      );
      return decision.allowed;
    }

    return this.authorization.can(principal, 'user', 'block', resource);
  }

  /** Platform route: `PATCH /admin/users/:userId/status`. */
  async changePlatformStatus(
    actorId: string,
    targetUserId: string,
    status: UserStatus,
  ): Promise<UserStatusSummary> {
    assertBlockStatus(status);

    const result = await this.prisma.$transaction(async (tx) => {
      await lockUser(tx, targetUserId);

      const current = await tx.user.findUnique({
        where: { id: targetUserId },
        select: userStatusSelect,
      });

      if (!current) {
        throw userNotFound();
      }

      assertNotSelf(actorId, targetUserId);

      if (current.status === status) {
        return { user: current, from: current.status, changed: false };
      }

      assertAllowedTransition(current.status, status);

      const updated = await tx.user.update({
        where: { id: targetUserId },
        data: { status },
        select: userStatusSelect,
      });

      if (status === UserStatus.suspended) {
        await revokeUserSessions(tx, targetUserId, 'user_suspended');
      }

      return { user: updated, from: current.status, changed: true };
    });

    if (result.changed) {
      this.audit('user.status_changed', {
        actorId,
        userId: targetUserId,
        from: result.from,
        to: status,
        scope: 'platform',
      });
    }

    return toUserStatusSummary(result.user);
  }

  /**
   * Owner route:
   * `PATCH /establishments/:establishmentId/memberships/:membershipId/user-status`.
   */
  async changeMemberUserStatus(
    tenant: TenantRequestContext,
    actorId: string,
    establishmentId: string,
    membershipId: string,
    status: UserStatus,
  ): Promise<MembershipUserStatusSummary> {
    assertBlockStatus(status);

    const result = await this.prisma.$transaction(async (tx) => {
      await lockEstablishment(tx, establishmentId);

      const membership = await tx.membership.findFirst({
        where: { id: membershipId, establishmentId },
        select: membershipStatusSelect,
      });

      if (!membership) {
        throw membershipNotFound();
      }

      const slugs = membership.groups.map((assignment) => assignment.group.slug);
      const ownerMemberships = await countOwnerMemberships(
        tx,
        membership.userId,
      );

      if (!tenant.isPlatformAdmin) {
        assertOwnerCanBlock(membership, slugs);
        if (ownerMemberships > 0) throw ownerBlocked();
      }

      // Object-level authorization: the route only proves identity and
      // tenant; the PDP decides with the target's attributes.
      const principal = await this.permissions.resolve(
        actorId,
        establishmentId,
      );
      const allowed = await this.authorizeBlock(
        principal,
        establishmentId,
        membership.userId,
        ownerMemberships > 0,
        slugs.includes(STAFF_GROUP_SLUG),
      );

      if (!allowed) {
        throw new AppError(
          403,
          'PERMISSION_DENIED',
          'No puedes cambiar el estado de este usuario.',
        );
      }

      await lockUser(tx, membership.userId);

      const current = await tx.user.findUnique({
        where: { id: membership.userId },
        select: userStatusSelect,
      });

      if (!current) {
        throw userNotFound();
      }

      assertNotSelf(actorId, membership.userId);

      if (current.status === status) {
        return {
          user: current,
          from: current.status,
          changed: false,
          membershipId: membership.id,
        };
      }

      assertAllowedTransition(current.status, status);

      const updated = await tx.user.update({
        where: { id: membership.userId },
        data: { status },
        select: userStatusSelect,
      });

      if (status === UserStatus.suspended) {
        await revokeUserSessions(tx, membership.userId, 'user_suspended');
      }

      return {
        user: updated,
        from: current.status,
        changed: true,
        membershipId: membership.id,
      };
    });

    if (result.changed) {
      this.audit('user.status_changed', {
        actorId,
        establishmentId,
        membershipId: result.membershipId,
        userId: result.user.id,
        from: result.from,
        to: status,
        scope: tenant.isPlatformAdmin ? 'platform' : 'establishment',
      });
    }

    return {
      membershipId: result.membershipId,
      userId: result.user.id,
      status: result.user.status,
    };
  }

  private audit(event: string, fields: Record<string, unknown>): void {
    this.logger.raw.info(
      {
        event,
        ...fields,
        decision: 'allow',
      },
      event,
    );
  }
}

export function toUserStatusSummary(user: UserStatusRow): UserStatusSummary {
  return {
    id: user.id,
    email: user.email,
    displayName: user.profile?.displayName ?? null,
    status: user.status,
  };
}

function assertBlockStatus(status: UserStatus): asserts status is UserBlockStatus {
  if (!(USER_BLOCK_STATUSES as readonly string[]).includes(status)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'status debe ser active o suspended.',
      [{ field: 'status', constraints: ['isIn'] }],
    );
  }
}

/** Only active <-> suspended is accepted; repeating the state is a 200 no-op. */
function assertAllowedTransition(from: UserStatus, to: UserBlockStatus): void {
  const allowed =
    (from === UserStatus.active && to === UserStatus.suspended) ||
    (from === UserStatus.suspended && to === UserStatus.active);

  if (!allowed) {
    throw new AppError(
      409,
      'INVALID_STATE',
      `No se puede cambiar el estado de "${from}" a "${to}".`,
    );
  }
}

function assertNotSelf(actorId: string, targetUserId: string): void {
  if (actorId === targetUserId) {
    throw new AppError(
      409,
      'CANNOT_CHANGE_OWN_STATUS',
      'No puedes cambiar el estado de tu propia cuenta.',
    );
  }
}

/**
 * The owner may only act on active staff memberships of their establishment.
 * Owners are rejected explicitly so the error does not depend on group order.
 */
function assertOwnerCanBlock(
  membership: MembershipStatusRow,
  slugs: readonly string[],
): void {
  if (slugs.includes(OWNER_GROUP_SLUG)) {
    throw new AppError(
      403,
      'PERMISSION_DENIED',
      'Un dueño no puede bloquear a otro dueño.',
    );
  }

  if (!slugs.includes(STAFF_GROUP_SLUG)) {
    throw new AppError(
      403,
      'PERMISSION_DENIED',
      'Solo puedes bloquear administradores (staff) de tu establecimiento.',
    );
  }

  if (membership.status !== MembershipStatus.active) {
    throw new AppError(
      409,
      'INVALID_STATE',
      'La membresía del usuario no está activa.',
    );
  }
}

/**
 * Closing the cross-tenant escalation hole: a staff member of this
 * establishment may be an owner somewhere else. Suspending the global account
 * would strip that other tenant's owner, so the owner route rejects it.
 */
async function countOwnerMemberships(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<number> {
  return tx.membership.count({
    where: {
      userId,
      status: MembershipStatus.active,
      groups: {
        some: {
          group: { slug: OWNER_GROUP_SLUG },
        },
      },
    },
  });
}

function ownerBlocked(): AppError {
  return new AppError(
    403,
    'PERMISSION_DENIED',
    'No puedes bloquear a un usuario que es dueño de un establecimiento.',
  );
}

async function revokeUserSessions(
  tx: Prisma.TransactionClient,
  userId: string,
  reason: string,
): Promise<number> {
  const sessions = await tx.session.findMany({
    where: { userId, revokedAt: null },
    select: { id: true },
  });
  if (sessions.length === 0) return 0;

  const sessionIds = sessions.map((session) => session.id);
  const now = new Date();

  await tx.session.updateMany({
    where: { id: { in: sessionIds } },
    data: { revokedAt: now, revokedReason: reason },
  });
  await tx.refreshToken.updateMany({
    where: { sessionId: { in: sessionIds }, revokedAt: null },
    data: { revokedAt: now },
  });

  return sessionIds.length;
}

async function lockUser(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<void> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id::text AS id
    FROM users
    WHERE id = ${userId}::uuid
    FOR UPDATE
  `;

  if (rows.length === 0) {
    throw userNotFound();
  }
}

async function lockEstablishment(
  tx: Prisma.TransactionClient,
  establishmentId: string,
): Promise<void> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id::text AS id
    FROM establishments
    WHERE id = ${establishmentId}::uuid
    FOR UPDATE
  `;

  if (rows.length === 0) {
    throw new AppError(
      404,
      'ESTABLISHMENT_NOT_FOUND',
      'El establecimiento no existe.',
    );
  }
}

function userNotFound(): AppError {
  return new AppError(404, 'USER_NOT_FOUND', 'El usuario no existe.');
}

function membershipNotFound(): AppError {
  return new AppError(
    404,
    'MEMBERSHIP_NOT_FOUND',
    'La membresía no existe en este establecimiento.',
  );
}
