import { AppError } from '@/common/errors/app-error';
import { PROFILE_FIELD_LIMITS, PROFILE_MIN_AGE_YEARS } from './profile.constants';

function validationError(field: string, message: string): AppError {
  return new AppError(400, 'VALIDATION_ERROR', message, [
    { field, constraints: [message] },
  ]);
}

export function parseBirthDate(raw: unknown): Date {
  if (typeof raw !== 'string') {
    throw validationError(
      'birthDate',
      'birthDate debe ser una fecha válida en formato YYYY-MM-DD.',
    );
  }

  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  if (!match) {
    throw validationError(
      'birthDate',
      'birthDate debe ser una fecha válida en formato YYYY-MM-DD.',
    );
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw validationError(
      'birthDate',
      'birthDate debe ser una fecha válida en formato YYYY-MM-DD.',
    );
  }

  const today = new Date();
  const todayUtc = Date.UTC(
    today.getUTCFullYear(),
    today.getUTCMonth(),
    today.getUTCDate(),
  );
  if (date.getTime() >= todayUtc) {
    throw validationError(
      'birthDate',
      'birthDate debe ser una fecha pasada.',
    );
  }

  let age = today.getUTCFullYear() - year;
  const monthDiff = today.getUTCMonth() - (month - 1);
  const dayDiff = today.getUTCDate() - day;
  if (monthDiff < 0 || (monthDiff === 0 && dayDiff < 0)) {
    age -= 1;
  }
  if (age < PROFILE_MIN_AGE_YEARS) {
    throw validationError(
      'birthDate',
      `Debes tener al menos ${PROFILE_MIN_AGE_YEARS} años para registrarte.`,
    );
  }

  return date;
}

export function requireTrimmedText(
  value: string,
  field: string,
  maxLength: number,
): string {
  const text = value.trim();
  if (!text) {
    throw validationError(field, `${field} es obligatorio.`);
  }
  if (text.length > maxLength) {
    throw validationError(
      field,
      `${field} no puede superar ${maxLength} caracteres.`,
    );
  }
  return text;
}

export function normalizeNationalId(raw: string): string {
  const digits = raw.trim().replace(/\D/g, '');
  const { nationalIdMinDigits, nationalIdMaxDigits } = PROFILE_FIELD_LIMITS;
  if (
    digits.length < nationalIdMinDigits ||
    digits.length > nationalIdMaxDigits
  ) {
    throw validationError(
      'nationalId',
      `nationalId debe tener entre ${nationalIdMinDigits} y ${nationalIdMaxDigits} dígitos.`,
    );
  }
  return digits;
}