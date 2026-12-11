import { AppError } from '@/common/errors/app-error';

export const IDEMPOTENCY_HEADER = 'idempotency-key';
const MAX_IDEMPOTENCY_KEY_LENGTH = 200;

/**
 * `Idempotency-Key` is optional. An empty/blank header means "no key"; a very
 * long key is rejected instead of being truncated (truncation would alias two
 * different clients).
 */
export function normalizeIdempotencyKey(
  value?: string | string[] | null,
): string | null {
  const raw = Array.isArray(value) ? value[0] : value;
  if (raw == null) return null;

  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (trimmed.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `Idempotency-Key no puede superar ${MAX_IDEMPOTENCY_KEY_LENGTH} caracteres.`,
      [{ field: 'Idempotency-Key', constraints: ['maxLength'] }],
    );
  }

  return trimmed;
}
