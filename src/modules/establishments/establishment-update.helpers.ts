import type { Prisma } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import {
  isStoredMediaUrl,
  MEDIA_URL_MAX_LENGTH,
  MEDIA_URL_PATTERN,
  normalizeMediaUrlInput,
} from '@/common/media/media-url';
import { isValidTimeZone } from '@/common/time/zoned-time';
import type { UpdateEstablishmentDto } from './dto/update-establishment.dto';
import { BRAND_COLOR_PATTERN } from './dto/update-establishment.dto';

const ISO_CURRENCY_PATTERN = /^[A-Z]{3}$/;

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

type Normalizer = (
  value: string | null,
  field: string,
  maxLength: number,
) => string | null;

export function validationError(field: string, message: string): AppError {
  return new AppError(400, 'VALIDATION_ERROR', message, [
    { field, constraints: [message] },
  ]);
}

/**
 * Trims optional profile text. An empty value clears the column (`null`), so a
 * client can remove contact data or a policy without a second endpoint.
 */
export function normalizeProfileText(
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

export interface EstablishmentProfileUpdate {
  data: Prisma.EstablishmentUpdateInput;
  changedFields: string[];
}

/**
 * Traduce el PATCH del perfil a los datos de Prisma.
 *
 * Valida y normaliza cada campo con la misma regla que el DTO — los llamadores
 * directos del servicio reciben el mismo contrato — y devuelve la lista de
 * campos escritos, que es lo único que se audita (nunca valores de contacto ni
 * texto de políticas).
 *
 * `mediaBaseUrl` es el dominio público del almacenamiento; sin él sólo pasan
 * las imágenes empaquetadas.
 */
export function buildEstablishmentProfileUpdate(
  dto: UpdateEstablishmentDto,
  mediaBaseUrl: string | null | undefined,
): EstablishmentProfileUpdate {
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

  // Branding público y foto de la sede: una sola regla para todas las imágenes
  // (dominio configurado o asset empaquetado) y los colores con el mismo
  // patrón que la restricción de base de datos. La edición viaja por el
  // endpoint que exige `establishment:update` sobre la sede.
  for (const field of ESTABLISHMENT_MEDIA_FIELDS) {
    if (dto[field] === undefined) continue;
    data[field] = normalizeEstablishmentMediaUrl(
      field,
      dto[field],
      mediaBaseUrl,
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

  return { data, changedFields };
}
