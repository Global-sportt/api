export function maskPhoneSuffix(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 4) return '****';
  return `****${digits.slice(-4)}`;
}

/** Teléfono para listados con `report:read` (no PII completo). */
export function maskPhoneForReport(phone: string | null | undefined): string | null {
  const trimmed = phone?.trim();
  if (!trimmed) return null;
  return maskPhoneSuffix(trimmed);
}