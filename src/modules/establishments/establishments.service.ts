import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  EstablishmentStatus,
  GroupScope,
  MembershipStatus,
  PermissionScope,
  Prisma,
  UserStatus,
} from '@prisma/client';
import {
  AUTHZ_PERMISSION_RESOLVER,
  type PermissionResolver,
} from '../../common/authz/authorization.types';
import {
  OWNER_GROUP_SLUG,
  STAFF_GROUP_SLUG,
} from '@/common/authz/permissions';
import { AppError } from '@/common/errors/app-error';
import { AppLogger } from '@/common/logging/app-logger.service';
import {
  isStoredMediaUrl,
  MEDIA_URL_MAX_LENGTH,
  MEDIA_URL_PATTERN,
  normalizeMediaUrlInput,
} from '@/common/media/media-url';
import { isValidTimeZone } from '@/common/time/zoned-time';
import type { TenantRequestContext } from '@/common/types/express';
import { AppConfigService } from '@/config/app-config.service';
import { PrismaService } from '@/prisma/prisma.service';
import type { AddMembershipDto } from './dto/add-membership.dto';
import type { CreateEstablishmentDto } from './dto/create-establishment.dto';
import type { UpdateEstablishmentDto } from './dto/update-establishment.dto';
import { BRAND_COLOR_PATTERN } from './dto/update-establishment.dto';
import {
  ESTABLISHMENT_LIFECYCLE_STATUSES,
  type EstablishmentLifecycleStatus,
} from './dto/update-establishment-status.dto';
import type { UpdateMembershipDto } from './dto/update-membership.dto';
import {
  insertEstablishmentWithOwner,
  parseCreateEstablishmentDto,
  type ParsedCreateEstablishment,
} from './establishment-create.helpers';
import { executeEstablishmentCreation } from './establishment-idempotency';
import { applyEstablishmentTextProfileUpdates } from './establishment-update.helpers';

const establishmentSelect = {
  id: true,
  name: true,
  slug: true,
  timezone: true,
  currency: true,
  address: true,
  city: true,
  description: true,
  latitude: true,
  longitude: true,
  geocodingStatus: true,
  logoUrl: true,
  primaryColor: true,
  secondaryColor: true,
  bannerUrl: true,
  contactPhone: true,
  contactEmail: true,
  cancellationPolicy: true,
  usagePolicy: true,
  rules: true,
  transferKey: true,
  imageUrl: true,
  paymentReminderMessageTemplate: true,
  status: true,
  notifyOwnerOnBooking: true,
  createdAt: true,
} satisfies Prisma.EstablishmentSelect;

const ISO_CURRENCY_PATTERN = /^[A-Z]{3}$/;

/** Contract limits for the editable profile text fields. */
const PROFILE_TEXT_LIMITS = {
  address: 300,
  city: 120,
  contactPhone: 40,
  cancellationPolicy: 4000,
  usagePolicy: 4000,
  rules: 4000,
  paymentReminderMessageTemplate: 500,
} as const;

/** Mismo tope que la restricción `establishments_description_length_check`. */
const ESTABLISHMENT_DESCRIPTION_MAX_LENGTH = 2000;

/**
 * Imágenes editables del perfil de la sede. Las tres comparten la regla de
 * `isStoredMediaUrl`: dominio público configurado del almacenamiento o asset
 * empaquetado (`/static/...`), con `MEDIA_URL_MAX_LENGTH` como tope.
 */
const ESTABLISHMENT_MEDIA_FIELDS = ['imageUrl', 'logoUrl', 'bannerUrl'] as const;

/** Colores del branding, validados con el patrón de la restricción de base. */
const ESTABLISHMENT_BRAND_COLOR_FIELDS = [
  'primaryColor',
  'secondaryColor',
] as const;

const membershipSelect = {
  id: true,
  userId: true,
  establishmentId: true,
  status: true,
  createdAt: true,
  user: {
    select: {
      email: true,
      profile: { select: { displayName: true } },
    },
  },
  groups: {
    select: {
      group: { select: { slug: true, name: true } },
    },
  },
} satisfies Prisma.MembershipSelect;

const membershipWithGroupsSelect = {
  id: true,
  userId: true,
  establishmentId: true,
  status: true,
  createdAt: true,
  groups: {
    select: {
      group: { select: { id: true, slug: true, name: true } },
    },
  },
} satisfies Prisma.MembershipSelect;

type EstablishmentSummary = Prisma.EstablishmentGetPayload<{
  select: typeof establishmentSelect;
}>;

type MembershipWithGroups = Prisma.MembershipGetPayload<{
  select: typeof membershipWithGroupsSelect;
}>;

type MembershipRow = Prisma.MembershipGetPayload<{
  select: typeof membershipSelect;
}>;

export interface MembershipSummary {
  id: string;
  userId: string;
  establishmentId: string;
  status: MembershipStatus;
  user?: { email: string; displayName: string | null };
  groups: Array<{ slug: string; name: string }>;
}

export interface CreatedEstablishmentDefaultSpace {
  id: string;
  name: string;
  slug: string;
  sport: string;
  presentationImageUrl: string;
}

export interface CreatedEstablishment extends EstablishmentSummary {
  defaultSpace: CreatedEstablishmentDefaultSpace;
  owner: {
    membershipId: string;
    userId: string;
    status: MembershipStatus;
    groups: string[];
  };
}

export interface MyEstablishment {
  id: string;
  name: string;
  slug: string;
  status: MembershipStatus;
  groups: string[];
}

@Injectable()
export class EstablishmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly logger: AppLogger,
    @Inject(AUTHZ_PERMISSION_RESOLVER)
    private readonly permissions: PermissionResolver,
    @Optional()
    private readonly config?: AppConfigService,
  ) {}

  /** Creates the establishment, first owner and default space atomically. */
  async create(
    actorId: string,
    dto: CreateEstablishmentDto,
    idempotencyHeader?: string,
  ): Promise<CreatedEstablishment> {
    return this.createParsed(
      actorId,
      parseCreateEstablishmentDto(dto),
      idempotencyHeader,
    );
  }

  /**
   * Same atomic creation and idempotent receipt as `create`, starting from an
   * already parsed input. The portal uses it because its venue DTO allows
   * optional contact fields, so it cannot be parsed by `parseCreateEstablishmentDto`.
   */
  async createParsed(
    actorId: string,
    input: ParsedCreateEstablishment,
    idempotencyHeader?: string,
    preflight?: (tx: Prisma.TransactionClient) => Promise<void>,
  ): Promise<CreatedEstablishment> {
    return executeEstablishmentCreation({
      prisma: this.prisma,
      actorId,
      idempotencyHeader,
      input,
      preflight,
      write: (tx) =>
        insertEstablishmentWithOwner(tx, input, establishmentSelect, findTenantGroup),
      onCreated: ({ id, owner }) =>
        this.audit('establishment.created', {
          actorId,
          establishmentId: id,
          ownerUserId: owner.userId,
          membershipId: owner.membershipId,
        }),
    });
  }

  /**
   * Writes establishment + owner membership + default space inside the
   * caller's transaction. Used by the portal owner onboarding, where the user
   * is created in the same transaction and the whole flow must roll back
   * together.
   */
  async createForNewOwner(
    tx: Prisma.TransactionClient,
    input: ParsedCreateEstablishment,
  ): Promise<CreatedEstablishment> {
    return insertEstablishmentWithOwner(
      tx,
      input,
      establishmentSelect,
      findTenantGroup,
    );
  }

  /** Platform listing. Read permission is enforced by `AuthorizationGuard`. */
  async list(): Promise<EstablishmentSummary[]> {
    return this.prisma.establishment.findMany({
      select: establishmentSelect,
      orderBy: { name: 'asc' },
    });
  }

  /**
   * Memberships of the authenticated user. `/me` is global context and never
   * uses `TenantGuard` or Cerbos.
   */
  async listMine(userId: string): Promise<MyEstablishment[]> {
    const memberships = await this.prisma.membership.findMany({
      where: { userId },
      select: {
        id: true,
        status: true,
        establishment: {
          select: {
            id: true,
            name: true,
            slug: true,
          },
        },
        groups: {
          select: { group: { select: { slug: true } } },
        },
      },
      orderBy: { establishment: { name: 'asc' } },
    });

    return memberships.map((membership) => ({
      id: membership.establishment.id,
      name: membership.establishment.name,
      slug: membership.establishment.slug,
      status: membership.status,
      groups: membership.groups.map((assignment) => assignment.group.slug),
    }));
  }

  async getById(establishmentId: string): Promise<EstablishmentSummary> {
    const establishment = await this.prisma.establishment.findUnique({
      where: { id: establishmentId },
      select: establishmentSelect,
    });

    if (!establishment) {
      throw establishmentNotFound();
    }

    return establishment;
  }

  /**
   * Partial update of the establishment profile.
   *
   * Only the declared fields are written. Validation is repeated here (not
   * only in the DTO) so direct service callers get the same contract. The
   * audit entry records the actor, the establishment and the changed field
   * names — never contact values or policy text.
   */
  async update(
    actorId: string,
    establishmentId: string,
    dto: UpdateEstablishmentDto,
  ): Promise<EstablishmentSummary> {
    const data: Prisma.EstablishmentUpdateInput = {};
    const changedFields: string[] = [];

    if (dto.name !== undefined && dto.name !== null) {
      const name = dto.name.trim();
      if (!name || name.length > 120) {
        throw validationError(
          'name',
          'El nombre debe tener entre 1 y 120 caracteres.',
        );
      }
      data.name = name;
      changedFields.push('name');
    }

    if (dto.timezone !== undefined && dto.timezone !== null) {
      if (!isValidTimeZone(dto.timezone)) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'timezone debe ser una zona IANA válida.',
          [{ field: 'timezone', constraints: ['isTimeZone'] }],
        );
      }
      data.timezone = dto.timezone;
      changedFields.push('timezone');
    }

    if (dto.currency !== undefined && dto.currency !== null) {
      if (!ISO_CURRENCY_PATTERN.test(dto.currency)) {
        throw validationError(
          'currency',
          'currency debe ser un código ISO de 3 letras en mayúsculas.',
        );
      }
      data.currency = dto.currency;
      changedFields.push('currency');
    }

    applyEstablishmentTextProfileUpdates(
      dto,
      data,
      changedFields,
      normalizeProfileText,
    );

    if (dto.notifyOwnerOnBooking !== undefined) {
      // `null` passes @IsOptional but cannot be stored in a boolean column:
      // reject it instead of silently clearing the preference.
      if (typeof dto.notifyOwnerOnBooking !== 'boolean') {
        throw validationError(
          'notifyOwnerOnBooking',
          'notifyOwnerOnBooking debe ser booleano.',
        );
      }
      data.notifyOwnerOnBooking = dto.notifyOwnerOnBooking;
      changedFields.push('notifyOwnerOnBooking');
    }

    if (dto.paymentReminderMessageTemplate !== undefined) {
      data.paymentReminderMessageTemplate = normalizeProfileText(
        dto.paymentReminderMessageTemplate,
        'paymentReminderMessageTemplate',
        PROFILE_TEXT_LIMITS.paymentReminderMessageTemplate,
      );
      changedFields.push('paymentReminderMessageTemplate');
    }

    // Branding público y foto de la sede: una sola regla para todas las
    // imágenes (dominio configurado o asset empaquetado) y los colores con el
    // mismo patrón que la restricción de base de datos. La edición viaja por
    // este endpoint, que exige `establishment:update` sobre la sede.
    for (const field of ESTABLISHMENT_MEDIA_FIELDS) {
      if (dto[field] === undefined) continue;
      data[field] = normalizeEstablishmentMediaUrl(
        field,
        dto[field],
        this.config?.r2Config?.publicBaseUrl,
      );
      changedFields.push(field);
    }

    for (const field of ESTABLISHMENT_BRAND_COLOR_FIELDS) {
      if (dto[field] === undefined) continue;
      data[field] = normalizeBrandColor(field, dto[field]);
      changedFields.push(field);
    }

    if (dto.description !== undefined) {
      data.description = normalizeProfileText(
        dto.description,
        'description',
        ESTABLISHMENT_DESCRIPTION_MAX_LENGTH,
      );
      changedFields.push('description');
    }

    if (changedFields.length === 0) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Debes indicar al menos un campo para actualizar.',
      );
    }

    const existing = await this.prisma.establishment.findUnique({
      where: { id: establishmentId },
      select: { id: true },
    });

    if (!existing) {
      throw establishmentNotFound();
    }

    const updated = await this.prisma.establishment.update({
      where: { id: establishmentId },
      data,
      select: establishmentSelect,
    });

    this.audit('establishment.updated', {
      actorId,
      establishmentId,
      changedFields,
    });

    return updated;
  }

  /**
   * Rotates or clears the transfer key under its own permission.
   *
   * `establishment:update` edits the profile; this action controls the key
   * that enables transfer payments and is frozen into every booking, so it is
   * sensitive and not granted to `staff`. The audit event carries the actor,
   * the effective scope and whether the key was cleared, never the key value.
   */
  async rotateTransferKey(
    actorId: string,
    establishmentId: string,
    transferKey: string | null | undefined,
  ): Promise<EstablishmentSummary> {
    if (transferKey === undefined) {
      throw validationError('transferKey', 'transferKey es obligatorio.');
    }

    const normalized = normalizeProfileText(transferKey, 'transferKey', 120);
    if (normalized !== null && normalized.length < 4) {
      throw validationError(
        'transferKey',
        'La llave de transferencias debe tener entre 4 y 120 caracteres.',
      );
    }

    const principal = await this.permissions.resolve(actorId, establishmentId);
    const scope: PermissionScope | null =
      principal.permissions['establishment:transfer-key'] ?? null;

    const result = await this.prisma.$transaction(async (tx) => {
      // FOR UPDATE serializes the rotation with a booking that is taking
      // FOR SHARE on the same row to freeze the key.
      const current = await lockEstablishment(tx, establishmentId);
      const updated = await tx.establishment.update({
        where: { id: establishmentId },
        data: { transferKey: normalized },
        select: establishmentSelect,
      });

      return { updated, changed: current.transferKey !== normalized };
    });

    this.audit('establishment.transfer_key_rotated', {
      actorId,
      establishmentId,
      scope,
      cleared: normalized === null,
      changed: result.changed,
    });

    return result.updated;
  }

  /**
   * Platform lifecycle: `active <-> suspended`.
   *
   * The establishment row is locked while the current state is read and the
   * new one is written, so two concurrent requests cannot both observe the
   * same source state. Repeating the current state is a 200 no-op (no write
   * and no `status_changed` audit entry); every other transition, including
   * any source state other than active/suspended, is a 409 INVALID_STATE.
   * Only the `status` column changes: spaces, schedules and bookings are
   * deliberately untouched so history and availability data survive.
   */
  async changeStatus(
    actorId: string,
    establishmentId: string,
    status: EstablishmentStatus,
  ): Promise<EstablishmentSummary> {
    if (!isLifecycleStatus(status)) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'status debe ser active o suspended.',
        [{ field: 'status', constraints: ['isIn'] }],
      );
    }

    const result = await this.prisma.$transaction(async (tx) => {
      await lockEstablishment(tx, establishmentId);

      const current = await tx.establishment.findUnique({
        where: { id: establishmentId },
        select: establishmentSelect,
      });

      if (!current) {
        throw new AppError(
          404,
          'ESTABLISHMENT_NOT_FOUND',
          'El establecimiento no existe.',
        );
      }

      if (current.status === status) {
        return { establishment: current, from: current.status, changed: false };
      }

      if (!isAllowedStatusTransition(current.status, status)) {
        throw new AppError(
          409,
          'INVALID_STATE',
          `No se puede cambiar el estado de "${current.status}" a "${status}".`,
        );
      }

      const updated = await tx.establishment.update({
        where: { id: establishmentId },
        data: { status },
        select: establishmentSelect,
      });

      return { establishment: updated, from: current.status, changed: true };
    });

    if (result.changed) {
      this.audit('establishment.status_changed', {
        actorId,
        establishmentId,
        from: result.from,
        to: status,
      });
    }

    return result.establishment;
  }

  async listMemberships(
    establishmentId: string,
  ): Promise<MembershipSummary[]> {
    const memberships = await this.prisma.membership.findMany({
      where: { establishmentId },
      select: membershipSelect,
      orderBy: [{ status: 'asc' }, { createdAt: 'asc' }],
    });

    return memberships.map((membership) => toMembershipSummary(membership));
  }

  /**
   * Adds or reactivates a membership with a single tenant group.
   *
   * Escalation (Q15): only platform-admin may assign `owner`; an owner may
   * assign `staff`. The same rule is enforced on PATCH through `groupSlug`.
   */
  async addMembership(
    tenant: TenantRequestContext,
    actorId: string,
    establishmentId: string,
    dto: AddMembershipDto,
  ): Promise<MembershipSummary> {
    assertCanAssignGroup(tenant, dto.groupSlug);

    const result = await this.prisma.$transaction(async (tx) => {
      const { transferKey } = await lockEstablishment(tx, establishmentId);

      if (dto.groupSlug === OWNER_GROUP_SLUG) {
        assertTransferKeyConfigured(transferKey);
      }

      const user = await tx.user.findUnique({
        where: { id: dto.userId },
        select: { id: true, status: true },
      });

      if (!user || user.status !== UserStatus.active) {
        throw new AppError(
          404,
          'USER_NOT_FOUND',
          'El usuario indicado no existe o no está activo.',
        );
      }

      const group = await findTenantGroup(
        tx,
        establishmentId,
        dto.groupSlug,
      );

      const existing = await tx.membership.findUnique({
        where: {
          userId_establishmentId: {
            userId: dto.userId,
            establishmentId,
          },
        },
        select: membershipWithGroupsSelect,
      });

      if (existing) {
        const wasActiveOwner = isActiveOwner(existing);
        const willBeOwner = dto.groupSlug === OWNER_GROUP_SLUG;

        if (wasActiveOwner && !willBeOwner) {
          await assertNotLastOwner(tx, establishmentId);
        }

        await tx.membership.update({
          where: { id: existing.id },
          data: { status: MembershipStatus.active },
        });

        await tx.membershipGroup.deleteMany({
          where: { membershipId: existing.id },
        });

        await tx.membershipGroup.create({
          data: {
            membershipId: existing.id,
            groupId: group.id,
            establishmentId,
          },
        });

        return buildMembershipSummary(
          existing.id,
          dto.userId,
          establishmentId,
          MembershipStatus.active,
          group,
        );
      }

      const membership = await tx.membership.create({
        data: {
          userId: dto.userId,
          establishmentId,
          status: MembershipStatus.active,
        },
        select: { id: true },
      });

      await tx.membershipGroup.create({
        data: {
          membershipId: membership.id,
          groupId: group.id,
          establishmentId,
        },
      });

      return buildMembershipSummary(
        membership.id,
        dto.userId,
        establishmentId,
        MembershipStatus.active,
        group,
      );
    });

    this.audit('membership.created', {
      actorId,
      establishmentId,
      membershipId: result.id,
      targetUserId: dto.userId,
      groupSlug: dto.groupSlug,
    });

    return result;
  }

  /**
   * Updates membership status and/or group.
   *
   * The last active owner cannot be removed, suspended or demoted. The check
   * and the write happen in one transaction with the establishment row locked.
   */
  async updateMembership(
    tenant: TenantRequestContext,
    actorId: string,
    establishmentId: string,
    membershipId: string,
    dto: UpdateMembershipDto,
  ): Promise<MembershipSummary> {
    if (!dto.status && !dto.groupSlug) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Debes indicar al menos un cambio de estado o de grupo.',
      );
    }

    if (dto.groupSlug) {
      assertCanAssignGroup(tenant, dto.groupSlug);
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const { transferKey } = await lockEstablishment(tx, establishmentId);

      const membership = await tx.membership.findFirst({
        where: { id: membershipId, establishmentId },
        select: membershipWithGroupsSelect,
      });

      if (!membership) {
        throw membershipNotFound();
      }

      const wasActiveOwner = isActiveOwner(membership);
      const nextStatus = dto.status ?? membership.status;
      const nextIsOwner = dto.groupSlug
        ? dto.groupSlug === OWNER_GROUP_SLUG
        : membership.groups.some(
            (assignment) => assignment.group.slug === OWNER_GROUP_SLUG,
          );

      // Closing an escalation hole: an owner cannot restore owner privileges
      // by reactivating a removed/suspended owner membership. Only a
      // platform-admin may create that transition.
      if (
        !tenant.isPlatformAdmin &&
        nextStatus === MembershipStatus.active &&
        nextIsOwner &&
        !wasActiveOwner
      ) {
        throw new AppError(
          403,
          'PERMISSION_DENIED',
          'Solo un administrador de plataforma puede asignar el grupo owner.',
        );
      }

      // Reactivating a removed owner or promoting staff to owner needs a
      // configured transfer key, same as creating a brand-new owner.
      if (
        nextStatus === MembershipStatus.active &&
        nextIsOwner &&
        !wasActiveOwner
      ) {
        assertTransferKeyConfigured(transferKey);
      }

      if (
        wasActiveOwner &&
        !(nextStatus === MembershipStatus.active && nextIsOwner)
      ) {
        await assertNotLastOwner(tx, establishmentId);
      }

      await tx.membership.update({
        where: { id: membership.id },
        data: { status: nextStatus },
      });

      const group = dto.groupSlug
        ? await findTenantGroup(tx, establishmentId, dto.groupSlug)
        : currentGroup(membership, nextIsOwner);

      if (dto.groupSlug) {
        await tx.membershipGroup.deleteMany({
          where: { membershipId: membership.id },
        });
        await tx.membershipGroup.create({
          data: {
            membershipId: membership.id,
            groupId: group.id,
            establishmentId,
          },
        });
      }

      return buildMembershipSummary(
        membership.id,
        membership.userId,
        establishmentId,
        nextStatus,
        group,
      );
    });

    this.audit('membership.updated', {
      actorId,
      establishmentId,
      membershipId: result.id,
      targetUserId: result.userId,
      status: dto.status ?? result.status,
      groupSlug: dto.groupSlug ?? result.groups[0]?.slug,
    });

    return result;
  }

  /** Soft-removes a membership (`status = removed`) with last-owner protection. */
  async removeMembership(
    tenant: TenantRequestContext,
    actorId: string,
    establishmentId: string,
    membershipId: string,
  ): Promise<MembershipSummary> {
    const result = await this.prisma.$transaction(async (tx) => {
      await lockEstablishment(tx, establishmentId);

      const membership = await tx.membership.findFirst({
        where: { id: membershipId, establishmentId },
        select: membershipWithGroupsSelect,
      });

      if (!membership) {
        throw membershipNotFound();
      }

      if (isActiveOwner(membership)) {
        await assertNotLastOwner(tx, establishmentId);
      }

      await tx.membership.update({
        where: { id: membership.id },
        data: { status: MembershipStatus.removed },
      });

      return buildMembershipSummary(
        membership.id,
        membership.userId,
        establishmentId,
        MembershipStatus.removed,
        currentGroup(membership, true),
      );
    });

    this.audit('membership.removed', {
      actorId,
      establishmentId,
      membershipId: result.id,
      targetUserId: result.userId,
    });

    return result;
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

function toMembershipSummary(membership: MembershipRow): MembershipSummary {
  return {
    id: membership.id,
    userId: membership.userId,
    establishmentId: membership.establishmentId,
    status: membership.status,
    user: {
      email: membership.user.email,
      displayName: membership.user.profile?.displayName ?? null,
    },
    groups: membership.groups.map((assignment) => ({
      slug: assignment.group.slug,
      name: assignment.group.name,
    })),
  };
}

function buildMembershipSummary(
  membershipId: string,
  userId: string,
  establishmentId: string,
  status: MembershipStatus,
  group: { slug: string; name: string },
): MembershipSummary {
  return {
    id: membershipId,
    userId,
    establishmentId,
    status,
    groups: [{ slug: group.slug, name: group.name }],
  };
}

function isActiveOwner(membership: MembershipWithGroups): boolean {
  return (
    membership.status === MembershipStatus.active &&
    membership.groups.some(
      (assignment) => assignment.group.slug === OWNER_GROUP_SLUG,
    )
  );
}

function currentGroup(
  membership: MembershipWithGroups,
  preferOwner: boolean,
): { id: string; slug: string; name: string } {
  const owner = membership.groups.find(
    (assignment) => assignment.group.slug === OWNER_GROUP_SLUG,
  );
  const staff = membership.groups.find(
    (assignment) => assignment.group.slug === STAFF_GROUP_SLUG,
  );
  const chosen = preferOwner ? (owner ?? staff) : (staff ?? owner);

  if (!chosen) {
    throw new AppError(
      409,
      'INVALID_STATE',
      'La membresía no tiene un grupo de establecimiento asignado.',
    );
  }

  return chosen.group;
}

function assertCanAssignGroup(
  tenant: TenantRequestContext,
  groupSlug: string,
): void {
  if (groupSlug === OWNER_GROUP_SLUG && !tenant.isPlatformAdmin) {
    throw new AppError(
      403,
      'PERMISSION_DENIED',
      'Solo un administrador de plataforma puede asignar el grupo owner.',
    );
  }
}

/**
 * Only the establishment owner charges by transfer, so a new or promoted
 * owner cannot exist while the establishment has no transfer key.
 */
function assertTransferKeyConfigured(transferKey: string | null): void {
  if (!transferKey) {
    throw new AppError(
      422,
      'TRANSFER_KEY_REQUIRED',
      'La sede debe tener configurada una llave de transferencias antes de asignar un dueño.',
    );
  }
}

async function findTenantGroup(
  tx: Prisma.TransactionClient,
  establishmentId: string,
  slug: string,
): Promise<{ id: string; slug: string; name: string }> {
  const group = await tx.securityGroup.findFirst({
    where: {
      establishmentId,
      slug,
      scope: GroupScope.establishment,
    },
    select: { id: true, slug: true, name: true },
  });

  if (!group) {
    throw new AppError(
      409,
      'INVALID_STATE',
      `El establecimiento no tiene configurado el grupo "${slug}".`,
    );
  }

  return group;
}

/**
 * Serializes membership mutations per establishment. `FOR UPDATE` on the
 * establishment row plus the active-owner count makes the last-owner check
 * safe under concurrent removals/demotions. The locked row also carries the
 * transfer key so owner assignment can validate it in the same transaction.
 */
async function lockEstablishment(
  tx: Prisma.TransactionClient,
  establishmentId: string,
): Promise<{ transferKey: string | null }> {
  const rows = await tx.$queryRaw<Array<{ transfer_key: string | null }>>`
    SELECT id::text AS id, transfer_key
    FROM establishments
    WHERE id = ${establishmentId}::uuid
    FOR UPDATE
  `;

  if (rows.length === 0) {
    throw establishmentNotFound();
  }

  return { transferKey: rows[0].transfer_key };
}

async function assertNotLastOwner(
  tx: Prisma.TransactionClient,
  establishmentId: string,
): Promise<void> {
  const activeOwners = await tx.membership.count({
    where: {
      establishmentId,
      status: MembershipStatus.active,
      groups: {
        some: {
          group: {
            slug: OWNER_GROUP_SLUG,
            establishmentId,
          },
        },
      },
    },
  });

  if (activeOwners <= 1) {
    throw new AppError(
      409,
      'INVALID_STATE',
      'No se puede quitar o degradar al último owner activo del establecimiento.',
    );
  }
}

function isLifecycleStatus(
  status: EstablishmentStatus,
): status is EstablishmentLifecycleStatus {
  return (ESTABLISHMENT_LIFECYCLE_STATUSES as readonly string[]).includes(
    status,
  );
}

/** The only two transitions accepted by the lifecycle endpoint. */
function isAllowedStatusTransition(
  from: EstablishmentStatus,
  to: EstablishmentLifecycleStatus,
): boolean {
  return (
    (from === EstablishmentStatus.active &&
      to === EstablishmentStatus.suspended) ||
    (from === EstablishmentStatus.suspended &&
      to === EstablishmentStatus.active)
  );
}

function membershipNotFound(): AppError {
  return new AppError(
    404,
    'MEMBERSHIP_NOT_FOUND',
    'La membresía no existe en este establecimiento.',
  );
}

function establishmentNotFound(): AppError {
  return new AppError(
    404,
    'ESTABLISHMENT_NOT_FOUND',
    'El establecimiento no existe.',
  );
}

function validationError(field: string, message: string): AppError {
  return new AppError(400, 'VALIDATION_ERROR', message, [
    { field, constraints: [message] },
  ]);
}

/**
 * Valida y normaliza una URL de imagen del perfil. Misma regla que la foto de
 * perfil del cliente y que la imagen de presentación de una cancha.
 */
function normalizeEstablishmentMediaUrl(
  field: (typeof ESTABLISHMENT_MEDIA_FIELDS)[number],
  value: string | null,
  base: string | null | undefined,
): string | null {
  const url = normalizeMediaUrlInput(value);
  if (url === null) return null;

  if (url.length > MEDIA_URL_MAX_LENGTH) {
    throw validationError(
      field,
      `${field} no puede superar ${MEDIA_URL_MAX_LENGTH} caracteres.`,
    );
  }

  if (!MEDIA_URL_PATTERN.test(url)) {
    throw validationError(
      field,
      `${field} debe ser una URL https o un asset empaquetado que empieza por /.`,
    );
  }

  if (!isStoredMediaUrl(url, base)) {
    throw validationError(
      field,
      `${field} debe ser una URL https del dominio de imágenes configurado.`,
    );
  }

  return url;
}

/** Color hexadecimal `#rgb` o `#rrggbb`; vacío limpia el color. */
function normalizeBrandColor(
  field: (typeof ESTABLISHMENT_BRAND_COLOR_FIELDS)[number],
  value: string | null,
): string | null {
  const color = normalizeMediaUrlInput(value);
  if (color === null) return null;

  if (!BRAND_COLOR_PATTERN.test(color)) {
    throw validationError(
      field,
      `${field} debe ser un color hexadecimal #rgb o #rrggbb.`,
    );
  }

  return color;
}

/**
 * Trims optional profile text. An empty value clears the column (`null`), so a
 * client can remove contact data or a policy without a second endpoint.
 */
function normalizeProfileText(
  value: string | null,
  field: string,
  maxLength: number,
): string | null {
  if (value === null) return null;

  const text = value.trim();
  if (!text) return null;

  if (text.length > maxLength) {
    throw validationError(
      field,
      `${field} no puede superar ${maxLength} caracteres.`,
    );
  }

  return text;
}

// Re-exported for tests that assert the invariant in isolation.
export { assertNotLastOwner };
