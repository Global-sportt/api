/**
 * Dobles de servicio para las suites de alta, edición, membresías, ubicación e
 * idempotencia de sedes.
 *
 * Los actores, membresías, filas de transacción y payloads que consumen los
 * specs viven aquí: los specs no declaran esos literales.
 */

import {
  EstablishmentStatus,
  GeocodingStatus,
  MembershipStatus,
} from '@prisma/client';
import type { CreateEstablishmentDto } from '@/modules/establishments/dto/create-establishment.dto';
import type { CreateMyEstablishmentDto } from '@/modules/establishments/dto/create-my-establishment.dto';
import type { UpdateEstablishmentDto } from '@/modules/establishments/dto/update-establishment.dto';
import type {
  CreatedEstablishment,
  CreatedEstablishmentDefaultSpace,
} from '@/modules/establishments/establishments.service';
import type {
  ParsedCreateEstablishment,
} from '@/modules/establishments/establishment-create.helpers';
import {
  ADDRESS,
  ADDRESS_123,
  ADDRESS_SIMPSONS,
  BANNER_URL,
  BLANK_TEXT,
  BRANDING_DESCRIPTION,
  CANCELLATION_POLICY,
  CITY,
  CONTACT_EMAIL,
  CONTACT_PHONE,
  COURT_NAME,
  COURT_SLUG,
  CURRENCY,
  CURRENCY_LOWERCASE,
  DEFAULT_SPACE_ID,
  DEFAULT_SPACE_IMAGE_PATH,
  DEFAULT_SPACE_ROW_ID,
  DEMO_TRANSFER_KEY,
  ESTABLISHMENT_ID,
  EVIL_BANNER_URL,
  FOREIGN_CURRENCY,
  FOREIGN_TIMEZONE,
  GEOCODED_LATITUDE,
  GEOCODED_LONGITUDE,
  INVALID_COLOR,
  INVALID_SPORT,
  LOCAL_CONTACT_PHONE,
  LONG_HEX_COLOR,
  MAIN_COURT_NAME,
  MAIN_SLUG,
  NORTH_SLUG,
  NORTH_VENUE_NAME,
  ORIGINAL_TRANSFER_REFERENCE,
  OTHER_LOGO_URL,
  OVER_LONG_TRANSFER_KEY,
  OWNER_ACCOUNT_ID,
  OWNER_GROUP_ID,
  OWNER_MEMBERSHIP_ROW_ID,
  OWNER_NAME,
  OWNER_SLUG,
  OWNER_USER_ID,
  PADDED_VENUE_NAME,
  PRIMARY_COLOR,
  PROFILE_BANNER_URL,
  PROFILE_LOGO_URL,
  RECEIPT_CREATED_AT,
  RELATIVE_LOGO_URL,
  RENOVATED_COURT_NAME,
  RESERVATIONS_EMAIL,
  SECOND_CONTACT_PHONE,
  SECONDARY_COLOR,
  SHORT_CONTACT_PHONE,
  SHORT_HEX_COLOR,
  SHORT_TRANSFER_KEY,
  SLUG,
  SOCCER_SLUG,
  SPORT_INPUT,
  STAFF_GROUP_ID,
  STAFF_NAME,
  STAFF_SLUG,
  TARGET_ACCOUNT_ID,
  TOO_LONG_IMAGE_URL,
  TRANSFER_KEY,
  USAGE_POLICY,
  USER_ID,
  VENUE_CONTACT_EMAIL,
  VENUE_CREATED_AT,
  VENUE_EMAIL,
  VENUE_EMAIL_UPPERCASE,
  VENUE_NAME,
  VENUE_RULES,
  VENUE_TIMEZONE,
  sportCoverPath,
} from './establishment-fixtures';

/** Grupos de autorización que provisiona el alta de una sede. */
export const OWNER_GROUP_ROW = {
  id: OWNER_GROUP_ID,
  slug: OWNER_SLUG,
  name: OWNER_NAME,
};
export const STAFF_GROUP_ROW = {
  id: STAFF_GROUP_ID,
  slug: STAFF_SLUG,
  name: STAFF_NAME,
};

/** Fila de sede que devuelve la creación/edición del servicio. */
export const VENUE_ROW = {
  id: ESTABLISHMENT_ID,
  name: COURT_NAME,
  notifyOwnerOnBooking: false,
  slug: COURT_SLUG,
  timezone: VENUE_TIMEZONE,
  currency: CURRENCY,
  address: ADDRESS,
  city: CITY,
  contactPhone: SECOND_CONTACT_PHONE,
  contactEmail: VENUE_EMAIL,
  cancellationPolicy: null,
  usagePolicy: null,
  rules: null,
  status: EstablishmentStatus.active,
  createdAt: VENUE_CREATED_AT,
};

/** Fila del lock de llave de transferencias (`$queryRaw`). */
export function transferKeyRow(transferKey: string | null = TRANSFER_KEY) {
  return [{ id: ESTABLISHMENT_ID, transfer_key: transferKey }];
}

/** Cancha por defecto que crea el alta, tal como la devuelve Prisma. */
export const DEFAULT_SPACE_ROW: {
  id: string;
  name: string;
  slug: string;
  sport: string | null;
  presentationImageUrl: string | null;
} = {
  id: DEFAULT_SPACE_ROW_ID,
  name: MAIN_COURT_NAME,
  slug: MAIN_SLUG,
  sport: SOCCER_SLUG,
  presentationImageUrl: sportCoverPath(SOCCER_SLUG),
};

/** Cancha por defecto sin portada: el servicio cae al catálogo de deportes. */
export const DEFAULT_SPACE_ROW_WITHOUT_COVER = {
  ...DEFAULT_SPACE_ROW,
  sport: null,
  presentationImageUrl: null,
};

/** Cuerpo válido de alta de sede (admin) con teléfono y deporte por normalizar. */
export const CREATE_VENUE_BODY = {
  name: COURT_NAME,
  slug: COURT_SLUG,
  address: ADDRESS_123,
  city: CITY,
  contactEmail: VENUE_CONTACT_EMAIL,
  contactPhone: SECOND_CONTACT_PHONE,
  sport: SPORT_INPUT,
  transferKey: DEMO_TRANSFER_KEY,
  ownerUserId: USER_ID,
};

/** Cuerpo válido de alta propia (onboarding, sin `ownerUserId`). */
export const MY_VENUE_BODY: CreateMyEstablishmentDto = {
  name: VENUE_NAME,
  slug: SLUG,
  address: ADDRESS,
  city: CITY,
  contactEmail: VENUE_EMAIL,
  contactPhone: SECOND_CONTACT_PHONE,
  sport: SOCCER_SLUG,
  transferKey: DEMO_TRANSFER_KEY,
};

/** Cuerpo de `parseCreateEstablishmentDto`: nombre con espacios y correo en mayúsculas. */
export const PARSE_CREATE_BODY: CreateEstablishmentDto = {
  name: PADDED_VENUE_NAME,
  slug: SLUG,
  ownerUserId: OWNER_USER_ID,
  transferKey: DEMO_TRANSFER_KEY,
  address: ADDRESS,
  city: CITY,
  contactEmail: VENUE_EMAIL_UPPERCASE,
  contactPhone: SECOND_CONTACT_PHONE,
  sport: SOCCER_SLUG,
  currency: CURRENCY_LOWERCASE,
};

/** Mismo cuerpo con un deporte fuera del catálogo. */
export const INVALID_SPORT_CREATE_BODY = {
  ...PARSE_CREATE_BODY,
  sport: INVALID_SPORT,
} as unknown as CreateEstablishmentDto;

/** Cuerpo que recibe `EstablishmentsService.create`. */
export const CREATE_VENUE_DTO: CreateEstablishmentDto = {
  name: COURT_NAME,
  slug: COURT_SLUG,
  ownerUserId: OWNER_ACCOUNT_ID,
  timezone: VENUE_TIMEZONE,
  currency: CURRENCY_LOWERCASE,
  transferKey: TRANSFER_KEY,
  address: ADDRESS_123,
  city: CITY,
  contactEmail: VENUE_CONTACT_EMAIL,
  contactPhone: LOCAL_CONTACT_PHONE,
  sport: SOCCER_SLUG,
};

/** Llaves de transferencia que el alta rechaza por vacías o fuera de rango. */
export const INVALID_CREATE_TRANSFER_KEYS = [
  '',
  BLANK_TEXT,
  SHORT_TRANSFER_KEY,
  OVER_LONG_TRANSFER_KEY,
];

/** Alta de membresía de staff para una sede existente. */
export const ADD_MEMBERSHIP_DTO = {
  userId: TARGET_ACCOUNT_ID,
  groupSlug: STAFF_SLUG,
};

/** Perfil completo que acepta la edición de sede. */
export const PROFILE_UPDATE: UpdateEstablishmentDto = {
  name: RENOVATED_COURT_NAME,
  timezone: FOREIGN_TIMEZONE,
  currency: FOREIGN_CURRENCY,
  address: ADDRESS_SIMPSONS,
  contactPhone: CONTACT_PHONE,
  contactEmail: RESERVATIONS_EMAIL,
  cancellationPolicy: CANCELLATION_POLICY,
  usagePolicy: USAGE_POLICY,
  rules: VENUE_RULES,
};

/** Branding autorizado de la sede. */
export const BRANDING_UPDATE: UpdateEstablishmentDto = {
  description: BRANDING_DESCRIPTION,
  logoUrl: PROFILE_LOGO_URL,
  bannerUrl: PROFILE_BANNER_URL,
  primaryColor: PRIMARY_COLOR,
  secondaryColor: SECONDARY_COLOR,
};

/** Branding rechazado por dominio ajeno, esquema inválido o URL larga. */
export const INVALID_BRANDING_PAYLOADS: UpdateEstablishmentDto[] = [
  { logoUrl: OTHER_LOGO_URL },
  { bannerUrl: EVIL_BANNER_URL },
  { logoUrl: RELATIVE_LOGO_URL },
  { bannerUrl: BANNER_URL },
  { imageUrl: TOO_LONG_IMAGE_URL },
];

/** Colores rechazados por no ser hexadecimales de 3 o 6 dígitos. */
export const INVALID_COLOR_PAYLOADS: UpdateEstablishmentDto[] = [
  { primaryColor: INVALID_COLOR },
  { secondaryColor: SHORT_HEX_COLOR },
  { primaryColor: LONG_HEX_COLOR },
];

/** Alta ya normalizada que recibe el escritor idempotente. */
export const PARSED_CREATE_INPUT: ParsedCreateEstablishment = {
  ownerUserId: OWNER_ACCOUNT_ID,
  name: NORTH_VENUE_NAME,
  slug: NORTH_SLUG,
  address: ADDRESS,
  city: CITY,
  contactEmail: CONTACT_EMAIL,
  contactPhone: SHORT_CONTACT_PHONE,
  sport: SOCCER_SLUG,
  presentationImageUrl: DEFAULT_SPACE_IMAGE_PATH,
  transferKey: ORIGINAL_TRANSFER_REFERENCE,
};

/** Cancha por defecto del alta tal como la expone la respuesta. */
export const CREATED_DEFAULT_SPACE: CreatedEstablishmentDefaultSpace = {
  id: DEFAULT_SPACE_ID,
  name: MAIN_COURT_NAME,
  slug: MAIN_SLUG,
  sport: PARSED_CREATE_INPUT.sport,
  presentationImageUrl: PARSED_CREATE_INPUT.presentationImageUrl,
};

/** Recibo del alta idempotente. */
export const CREATED_VENUE: CreatedEstablishment = {
  id: ESTABLISHMENT_ID,
  name: PARSED_CREATE_INPUT.name,
  slug: PARSED_CREATE_INPUT.slug,
  address: PARSED_CREATE_INPUT.address,
  city: CITY,
  description: null,
  logoUrl: null,
  primaryColor: null,
  secondaryColor: null,
  bannerUrl: null,
  latitude: null,
  longitude: null,
  geocodingStatus: GeocodingStatus.pending,
  contactEmail: PARSED_CREATE_INPUT.contactEmail,
  contactPhone: PARSED_CREATE_INPUT.contactPhone,
  timezone: VENUE_TIMEZONE,
  currency: CURRENCY,
  cancellationPolicy: null,
  usagePolicy: null,
  rules: null,
  imageUrl: null,
  transferKey: PARSED_CREATE_INPUT.transferKey,
  paymentReminderMessageTemplate: null,
  status: EstablishmentStatus.active,
  notifyOwnerOnBooking: true,
  createdAt: RECEIPT_CREATED_AT,
  defaultSpace: CREATED_DEFAULT_SPACE,
  owner: {
    membershipId: OWNER_MEMBERSHIP_ROW_ID,
    userId: PARSED_CREATE_INPUT.ownerUserId,
    status: MembershipStatus.active,
    groups: [OWNER_SLUG],
  },
};

/** Lectura geocodificada vigente del punto de la sede. */
export const GEOCODED_VIEW = {
  city: CITY,
  latitude: GEOCODED_LATITUDE,
  longitude: GEOCODED_LONGITUDE,
  geocodingStatus: GeocodingStatus.ok,
};



