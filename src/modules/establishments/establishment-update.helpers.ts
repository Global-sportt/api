import type { Prisma } from '@prisma/client';
import type { UpdateEstablishmentDto } from './dto/update-establishment.dto';

const PROFILE_TEXT_LIMITS = {
  address: 300,
  city: 120,
  contactPhone: 40,
  cancellationPolicy: 4000,
  usagePolicy: 4000,
  rules: 4000,
} as const;

type Normalizer = (
  value: string | null,
  field: string,
  maxLength: number,
) => string | null;

export function applyEstablishmentTextProfileUpdates(
  dto: UpdateEstablishmentDto,
  data: Prisma.EstablishmentUpdateInput,
  changedFields: string[],
  normalizeProfileText: Normalizer,
): void {
  if (dto.address !== undefined) {
    data.address = normalizeProfileText(
      dto.address,
      'address',
      PROFILE_TEXT_LIMITS.address,
    );
    changedFields.push('address');
  }

  if (dto.city !== undefined) {
    data.city = normalizeProfileText(dto.city, 'city', PROFILE_TEXT_LIMITS.city);
    changedFields.push('city');
  }

  if (dto.contactPhone !== undefined) {
    data.contactPhone = normalizeProfileText(
      dto.contactPhone,
      'contactPhone',
      PROFILE_TEXT_LIMITS.contactPhone,
    );
    changedFields.push('contactPhone');
  }

  if (dto.contactEmail !== undefined) {
    data.contactEmail = normalizeProfileText(
      dto.contactEmail,
      'contactEmail',
      254,
    );
    changedFields.push('contactEmail');
  }

  if (dto.cancellationPolicy !== undefined) {
    data.cancellationPolicy = normalizeProfileText(
      dto.cancellationPolicy,
      'cancellationPolicy',
      PROFILE_TEXT_LIMITS.cancellationPolicy,
    );
    changedFields.push('cancellationPolicy');
  }

  if (dto.usagePolicy !== undefined) {
    data.usagePolicy = normalizeProfileText(
      dto.usagePolicy,
      'usagePolicy',
      PROFILE_TEXT_LIMITS.usagePolicy,
    );
    changedFields.push('usagePolicy');
  }

  if (dto.rules !== undefined) {
    data.rules = normalizeProfileText(
      dto.rules,
      'rules',
      PROFILE_TEXT_LIMITS.rules,
    );
    changedFields.push('rules');
  }
}