import { AppError } from '@/common/errors/app-error';
import { isValidTimeZone } from '@/common/time/zoned-time';
import type { ParsedCreateEstablishment } from '@/modules/establishments/establishment-create.helpers';
import {
  normalizeEstablishmentSport,
  presentationImageForSport,
} from '@/modules/establishments/sport-catalog';
import type { PortalEstablishmentDto } from './dto/portal-establishment.dto';

const ISO_CURRENCY_PATTERN = /^[A-Z]{3}$/;
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const PORTAL_DEFAULT_TIMEZONE = 'America/Bogota';
export const PORTAL_DEFAULT_CURRENCY = 'COP';
export const PORTAL_DEFAULT_SPORT = 'futbol';

const PORTAL_TEXT_LIMITS = {
  name: 120,
  slug: 80,
  address: 300,
  city: 120,
  contactPhone: 40,
  contactEmail: 254,
} as const;

/**
 * Normaliza el bloque de sede del portal al mismo shape que usan los flujos de
 * alta existentes. Los campos de contacto opcionales pasan a `null` y el correo
 * de contacto cae al correo del actor para que la sede nunca quede sin uno.
 *
 * Se valida aquí (no solo en el DTO) porque el servicio es invocable desde
 * otros módulos y ambos caminos del portal deben compartir exactamente las
 * mismas reglas.
 */
export function parsePortalEstablishment(
  input: PortalEstablishmentDto,
  ownerEmail: string,
): Omit<ParsedCreateEstablishment, 'ownerUserId'> {
  const name = requireTrimmed(
    input.name,
    'establishment.name',
    PORTAL_TEXT_LIMITS.name,
  );

  const slug = input.slug?.trim().toLowerCase();
  if (!slug || slug.length > PORTAL_TEXT_LIMITS.slug || !SLUG_PATTERN.test(slug)) {
    throw fieldError(
      'establishment.slug',
      'El slug solo admite minúsculas, números y guiones simples entre palabras.',
    );
  }

  const transferKey = input.transferKey?.trim();
  if (!transferKey || transferKey.length < 4 || transferKey.length > 120) {
    throw fieldError(
      'establishment.transferKey',
      'La llave de transferencias debe tener entre 4 y 120 caracteres.',
    );
  }

  if (input.timezone && !isValidTimeZone(input.timezone)) {
    throw fieldError(
      'establishment.timezone',
      'timezone debe ser una zona IANA válida.',
    );
  }

  const currency = input.currency?.trim().toUpperCase();
  if (currency && !ISO_CURRENCY_PATTERN.test(currency)) {
    throw fieldError(
      'establishment.currency',
      'currency debe ser un código ISO de 3 letras.',
    );
  }

  const sport = normalizeEstablishmentSport(input.sport ?? PORTAL_DEFAULT_SPORT);
  if (!sport) {
    throw fieldError(
      'establishment.sport',
      'El deporte principal de la sede no es válido.',
    );
  }

  return {
    name,
    slug,
    transferKey,
    sport,
    presentationImageUrl: presentationImageForSport(sport),
    address: optionalTrimmed(
      input.address,
      'establishment.address',
      PORTAL_TEXT_LIMITS.address,
    ),
    city: optionalTrimmed(
      input.city,
      'establishment.city',
      PORTAL_TEXT_LIMITS.city,
    ),
    contactPhone: optionalTrimmed(
      input.contactPhone,
      'establishment.contactPhone',
      PORTAL_TEXT_LIMITS.contactPhone,
    ),
    contactEmail:
      optionalTrimmed(
        input.contactEmail,
        'establishment.contactEmail',
        PORTAL_TEXT_LIMITS.contactEmail,
      )?.toLowerCase() ?? ownerEmail.trim().toLowerCase(),
    timezone: input.timezone ?? PORTAL_DEFAULT_TIMEZONE,
    currency: currency ?? PORTAL_DEFAULT_CURRENCY,
  };
}

function fieldError(field: string, message: string): AppError {
  return new AppError(400, 'VALIDATION_ERROR', message, [
    { field, constraints: ['invalid'] },
  ]);
}

function requireTrimmed(
  value: string,
  field: string,
  maxLength: number,
): string {
  const trimmed = value?.trim() ?? '';
  if (!trimmed || trimmed.length > maxLength) {
    throw fieldError(field, `El campo ${field} es obligatorio o supera el límite.`);
  }
  return trimmed;
}

function optionalTrimmed(
  value: string | undefined,
  field: string,
  maxLength: number,
): string | null {
  if (value === undefined) return null;

  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLength) {
    throw fieldError(field, `El campo ${field} supera el límite.`);
  }
  return trimmed;
}
