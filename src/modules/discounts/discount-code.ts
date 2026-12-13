import { AppError } from '@/common/errors/app-error';

/**
 * Formato del código tal como lo escribe el dueño de la sede: 3 a 32
 * caracteres, empieza por letra o número y admite guiones y guiones bajos.
 * El servicio lo normaliza a mayúsculas antes de guardarlo o buscarlo.
 */
export const DISCOUNT_CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{2,31}$/;

export const DISCOUNT_CODE_MIN_PERCENTAGE = 1;
export const DISCOUNT_CODE_MAX_PERCENTAGE = 100;

/** Mayúsculas y sin espacios en los extremos: VERANO10 == verano10. */
export function normalizeDiscountCode(raw: string): string {
  return raw.trim().toUpperCase();
}

export function isValidDiscountPercentage(value: number): boolean {
  return (
    Number.isInteger(value) &&
    value >= DISCOUNT_CODE_MIN_PERCENTAGE &&
    value <= DISCOUNT_CODE_MAX_PERCENTAGE
  );
}

export interface DiscountAmounts {
  /** Importe base calculado por el servidor para la franja. */
  baseMinor: bigint;
  /** Monto restado, redondeado hacia abajo al minuto. */
  discountMinor: bigint;
  /** Importe final que paga el cliente. */
  totalMinor: bigint;
}

/**
 * Aplica un porcentaje entero sobre la tarifa calculada por el servidor.
 * Se redondea hacia abajo para nunca descontar más de lo que corresponde ni
 * producir un total negativo (con 100 % el total es 0).
 */
export function applyDiscount(baseMinor: bigint, percentage: number): DiscountAmounts {
  if (!isValidDiscountPercentage(percentage)) {
    throw new RangeError('El porcentaje de descuento debe ser un entero entre 1 y 100.');
  }
  if (baseMinor < 0n) {
    throw new RangeError('La tarifa base no puede ser negativa.');
  }

  const discountMinor = (baseMinor * BigInt(percentage)) / 100n;
  return {
    baseMinor,
    discountMinor,
    totalMinor: baseMinor - discountMinor,
  };
}

export interface DiscountCodeState {
  establishmentId: string;
  percentage: number;
  validFrom: Date;
  validUntil: Date;
  active: boolean;
  usedAt: Date | null;
}

/**
 * Un código solo es canjeable en su sede, dentro de su vigencia y si ninguna
 * reserva lo consumió antes. Cualquier otro caso es el mismo error: no se
 * revela si el código existe en otra sede ni si ya fue usado.
 */
export function isDiscountCodeRedeemable(
  code: DiscountCodeState | null | undefined,
  establishmentId: string,
  now: Date = new Date(),
): code is DiscountCodeState {
  return Boolean(
    code &&
      code.usedAt === null &&
      code.active &&
      code.establishmentId === establishmentId &&
      code.validFrom.getTime() <= now.getTime() &&
      code.validUntil.getTime() >= now.getTime() &&
      isValidDiscountPercentage(code.percentage),
  );
}

export function discountCodeNotApplicable(): AppError {
  return new AppError(
    422,
    'DISCOUNT_CODE_NOT_APPLICABLE',
    'El código de descuento no existe, no está vigente, es de otra sede o ya fue usado.',
  );
}

export function discountCodeConflict(code: string): AppError {
  return new AppError(
    409,
    'DISCOUNT_CODE_EXISTS',
    `El código ${code} ya existe en esta sede.`,
  );
}

export function discountCodeNotFound(): AppError {
  return new AppError(
    404,
    'DISCOUNT_CODE_NOT_FOUND',
    'El código de descuento no está disponible.',
  );
}
