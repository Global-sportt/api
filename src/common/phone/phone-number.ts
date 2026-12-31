const COLOMBIAN_MOBILE_PATTERN = /^3\d{9}$/;
const COUNTRY_CODE = '57';

/**
 * Normaliza un celular colombiano a `57` + 10 dígitos (`573001234567`).
 *
 * Acepta el número con espacios, guiones, paréntesis o con el indicativo `+57`.
 * Devuelve `null` cuando no es un celular colombiano válido: los códigos se
 * envían por WhatsApp solo a móviles del país.
 */
export function normalizeColombianMobile(
  raw: string | null | undefined,
): string | null {
  if (typeof raw !== 'string') return null;
  const digits = raw.replace(/\D/g, '');
  const national =
    digits.length === COUNTRY_CODE.length + 10 && digits.startsWith(COUNTRY_CODE)
      ? digits.slice(COUNTRY_CODE.length)
      : digits;
  return COLOMBIAN_MOBILE_PATTERN.test(national)
    ? `${COUNTRY_CODE}${national}`
    : null;
}

/** Diez dígitos nacionales del celular ya normalizado (sin indicativo). */
export function nationalMobileDigits(normalized: string): string {
  return normalized.replace(/\D/g, '').slice(-10);
}
