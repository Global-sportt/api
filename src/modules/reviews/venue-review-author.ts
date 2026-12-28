/** Nombre que se publica cuando la persona no tiene perfil con nombre. */
export const ANONYMOUS_REVIEWER_NAME = 'Cliente de Global Sport';

/** Campos del perfil que se usan para armar el nombre público. */
export interface ReviewerProfile {
  displayName: string | null;
  firstName: string | null;
  lastName: string | null;
}

/**
 * Nombre presentable de quien reseñó: nombre y apellido con la inicial del
 * apellido (`Ana M.`). Nunca se publica el nombre completo ni el correo: las
 * reseñas se leen sin sesión.
 *
 * Un perfil de OAuth puede traer el correo como `firstName` o como
 * `displayName` (la creación OAuth no separa nombre y apellido), así que un
 * candidato con forma de correo se publica como anónimo.
 */
export function publicReviewerName(
  profile: ReviewerProfile | null | undefined,
): string {
  const firstName = profile?.firstName?.trim() ?? '';
  const lastName = profile?.lastName?.trim() ?? '';

  if (firstName) {
    if (looksLikeEmail(firstName)) return ANONYMOUS_REVIEWER_NAME;
    return lastName ? `${firstName} ${initial(lastName)}` : firstName;
  }

  const displayName = profile?.displayName?.trim() ?? '';
  if (!displayName) return ANONYMOUS_REVIEWER_NAME;

  const parts = displayName.split(/\s+/).filter(Boolean);
  const first = parts[0] ?? '';
  if (!first || looksLikeEmail(first)) return ANONYMOUS_REVIEWER_NAME;
  if (parts.length < 2) return first;

  return `${first} ${initial(parts[1])}`;
}

/** Un nombre público nunca lleva `@`: así se descarta un correo usado como nombre. */
function looksLikeEmail(word: string): boolean {
  return word.includes('@');
}

function initial(word: string): string {
  return `${word.charAt(0).toUpperCase()}.`;
}
