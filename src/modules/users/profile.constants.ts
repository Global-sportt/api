export const PROFILE_SEX_VALUES = [
  'masculino',
  'femenino',
  'otro',
  'no_especifica',
] as const;

export type ProfileSexValue = (typeof PROFILE_SEX_VALUES)[number];

export const PROFILE_FIELD_LIMITS = {
  firstName: 80,
  lastName: 80,
  nationalIdMinDigits: 6,
  nationalIdMaxDigits: 10,
  residenceAddress: 300,
  residenceCity: 120,
} as const;

export const NATIONAL_ID_PATTERN = /^[0-9]{6,10}$/;

/** Edad mínima al registrarse (años cumplidos). */
export const PROFILE_MIN_AGE_YEARS = 13;

export function buildDisplayName(firstName: string, lastName: string): string {
  return `${firstName} ${lastName}`.replace(/\s+/g, ' ').trim();
}

/**
 * Nombre visible de una cuenta OAuth que no trae nombre utilizable. **Nunca se
 * deriva del correo**: la parte local puede ser el nombre real de la persona y
 * el nombre visible se publica (por ejemplo en las reseñas de sede).
 */
export const DEFAULT_OAUTH_DISPLAY_NAME = 'Jugador';