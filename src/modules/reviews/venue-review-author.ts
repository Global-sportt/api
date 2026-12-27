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
 */
export function publicReviewerName(
  profile: ReviewerProfile | null | undefined,
): string {
  const firstName = profile?.firstName?.trim() ?? '';
  const lastName = profile?.lastName?.trim() ?? '';

  if (firstName) {
    return lastName ? `${firstName} ${initial(lastName)}` : firstName;
  }

  const displayName = profile?.displayName?.trim() ?? '';
  if (!displayName) return ANONYMOUS_REVIEWER_NAME;

  const parts = displayName.split(/\s+/).filter(Boolean);
  if (parts.length < 2) return parts[0] ?? ANONYMOUS_REVIEWER_NAME;

  return `${parts[0]} ${initial(parts[1])}`;
}

function initial(word: string): string {
  return `${word.charAt(0).toUpperCase()}.`;
}
