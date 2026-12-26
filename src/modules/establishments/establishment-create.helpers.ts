import {
  EstablishmentStatus,
  MembershipStatus,
  SpaceStatus,
  UserStatus,
  type Prisma,
} from '@prisma/client';
import {
  OWNER_GROUP_SLUG,
  SYSTEM_KEY_OWNER,
} from '@/common/authz/permissions';
import { provisionEstablishmentGroups } from '@/common/authz/establishment-groups';
import { lockOwnerEstablishments } from '@/common/db/advisory-lock';
import { AppError } from '@/common/errors/app-error';
import { assertFreeEstablishmentLimit } from '@/common/plans/plan-limits';
import { isValidTimeZone } from '@/common/time/zoned-time';
import type { CreateEstablishmentDto } from './dto/create-establishment.dto';
import type { CreatedEstablishment } from './establishments.service';
import {
  DEFAULT_SPACE_NAME,
  DEFAULT_SPACE_SLUG,
  normalizeEstablishmentSport,
  presentationImageForSport,
} from './sport-catalog';

const CREATE_TEXT_LIMITS = {
  address: 300,
  city: 120,
  contactPhone: 40,
} as const;

export interface ParsedCreateEstablishment {
  name: string;
  slug: string;
  ownerUserId: string;
  transferKey: string;
  address: string | null;
  city: string | null;
  contactPhone: string | null;
  contactEmail: string | null;
  sport: string;
  presentationImageUrl: string;
  timezone?: string;
  currency?: string;
}

export function parseCreateEstablishmentDto(
  dto: CreateEstablishmentDto,
): ParsedCreateEstablishment {
  const name = dto.name.trim();
  if (!name) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'El nombre del establecimiento es obligatorio.',
    );
  }

  const address = requireTrimmedField(dto.address, 'address', CREATE_TEXT_LIMITS.address);
  const city = requireTrimmedField(dto.city, 'city', CREATE_TEXT_LIMITS.city);
  const contactPhone = requireTrimmedField(
    dto.contactPhone,
    'contactPhone',
    CREATE_TEXT_LIMITS.contactPhone,
  );
  const contactEmail = dto.contactEmail.trim().toLowerCase();
  if (!contactEmail) {
    throw fieldError('contactEmail', 'El correo de la sede es obligatorio.');
  }

  const sport = normalizeEstablishmentSport(dto.sport);
  if (!sport) {
    throw fieldError('sport', 'El deporte principal de la sede no es válido.');
  }

  const transferKey = dto.transferKey?.trim();
  if (!transferKey || transferKey.length < 4 || transferKey.length > 120) {
    throw fieldError(
      'transferKey',
      'La llave de transferencias debe tener entre 4 y 120 caracteres.',
    );
  }

  if (dto.timezone && !isValidTimeZone(dto.timezone)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'timezone debe ser una zona IANA válida.',
      [{ field: 'timezone', constraints: ['isTimeZone'] }],
    );
  }

  return {
    name,
    slug: dto.slug,
    ownerUserId: dto.ownerUserId,
    transferKey,
    address,
    city,
    contactPhone,
    contactEmail,
    sport,
    presentationImageUrl: presentationImageForSport(sport),
    ...(dto.timezone ? { timezone: dto.timezone } : {}),
    ...(dto.currency ? { currency: dto.currency.toUpperCase() } : {}),
  };
}

export function establishmentOwnerUnavailable(): AppError {
  return new AppError(
    422,
    'OWNER_NOT_FOUND',
    'El usuario indicado como owner no existe o no está activo.',
  );
}

export async function insertEstablishmentWithOwner(
  tx: Prisma.TransactionClient,
  input: ParsedCreateEstablishment,
  establishmentSelect: Prisma.EstablishmentSelect,
  findTenantGroup: (
    client: Prisma.TransactionClient,
    establishmentId: string,
    slug: string,
  ) => Promise<{ id: string }>,
): Promise<CreatedEstablishment> {
  const owner = await tx.user.findUnique({
    where: { id: input.ownerUserId },
    select: { id: true, status: true },
  });

  if (!owner || owner.status !== UserStatus.active) {
    throw establishmentOwnerUnavailable();
  }

  // La cuota se decide bajo un lock por owner dentro de esta transacción:
  // dos altas concurrentes del mismo owner no pueden leer el mismo conteo y
  // confirmar dos sedes gratuitas. El replay idempotente ya retornó antes de
  // llegar a este escritor, así que no consume ni espera por la cuota.
  await lockOwnerEstablishments(tx, owner.id);

  // Límite por cuenta: un owner no puede acumular sedes gratuitas.
  const freeOwned = await tx.establishment.count({
    where: {
      planId: 'free',
      memberships: {
        some: {
          userId: owner.id,
          status: MembershipStatus.active,
          groups: { some: { group: { systemKey: SYSTEM_KEY_OWNER } } },
        },
      },
    },
  });
  assertFreeEstablishmentLimit(freeOwned);

  const establishment = await tx.establishment.create({
    data: {
      name: input.name,
      slug: input.slug,
      status: EstablishmentStatus.active,
      transferKey: input.transferKey,
      address: input.address,
      city: input.city,
      contactPhone: input.contactPhone,
      contactEmail: input.contactEmail,
      ...(input.timezone ? { timezone: input.timezone } : {}),
      ...(input.currency ? { currency: input.currency } : {}),
    },
    select: establishmentSelect,
  });

  await provisionEstablishmentGroups(tx, establishment.id);

  const membership = await tx.membership.create({
    data: {
      userId: owner.id,
      establishmentId: establishment.id,
      status: MembershipStatus.active,
    },
    select: { id: true },
  });

  const ownerGroup = await findTenantGroup(tx, establishment.id, OWNER_GROUP_SLUG);

  await tx.membershipGroup.create({
    data: {
      membershipId: membership.id,
      groupId: ownerGroup.id,
      establishmentId: establishment.id,
    },
  });

  const defaultSpace = await tx.space.create({
    data: {
      establishmentId: establishment.id,
      name: DEFAULT_SPACE_NAME,
      slug: DEFAULT_SPACE_SLUG,
      sport: input.sport,
      presentationImageUrl: input.presentationImageUrl,
      status: SpaceStatus.active,
    },
    select: {
      id: true,
      name: true,
      slug: true,
      sport: true,
      presentationImageUrl: true,
    },
  });

  return {
    ...establishment,
    defaultSpace: {
      ...defaultSpace,
      sport: defaultSpace.sport ?? input.sport,
      presentationImageUrl: defaultSpace.presentationImageUrl ?? input.presentationImageUrl,
    },
    owner: {
      membershipId: membership.id,
      userId: owner.id,
      status: MembershipStatus.active,
      groups: [OWNER_GROUP_SLUG],
    },
  };
}

function fieldError(field: string, message: string): AppError {
  return new AppError(400, 'VALIDATION_ERROR', message, [
    { field, constraints: ['invalid'] },
  ]);
}

function requireTrimmedField(
  value: string,
  field: string,
  maxLength: number,
): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) {
    throw fieldError(field, `El campo ${field} es obligatorio o supera el límite.`);
  }
  return trimmed;
}