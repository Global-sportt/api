import { AppError } from '@/common/errors/app-error';
import { isExclusionViolation } from '@/modules/bookings/booking-errors';

/**
 * Traduce la violación de exclusión GiST (23P01) de PostgreSQL al contrato de
 * la API. La base de datos es la autoridad del solape: dos peticiones
 * concurrentes nunca pueden crear turnos solapados, y la perdedora ve el mismo
 * 409 que una petición secuencial. La exclusión de la sede cubre también los
 * turnos ya cerrados, porque el cierre diario suma sus fotos.
 */
export function rethrowShiftOverlap(error: unknown): never {
  if (isExclusionViolation(error)) {
    throw new AppError(
      409,
      'SHIFT_OVERLAP',
      'El turno se solapa con otro turno de la sede o con un turno abierto del responsable.',
    );
  }

  throw error;
}

export function shiftNotFound(): AppError {
  return new AppError(404, 'SHIFT_NOT_FOUND', 'El turno no existe.');
}

export function shiftAlreadyClosed(): AppError {
  return new AppError(
    409,
    'SHIFT_ALREADY_CLOSED',
    'El turno ya está cerrado; reábrelo antes de volver a cerrarlo.',
  );
}

export function shiftAlreadyOpen(): AppError {
  return new AppError(409, 'SHIFT_ALREADY_OPEN', 'El turno ya está abierto.');
}

export function shiftReassignConflict(): AppError {
  return new AppError(
    409,
    'SHIFT_REASSIGN_CONFLICT',
    'El turno cambió mientras se reasignaba; vuelve a consultarlo.',
  );
}

export function shiftCloseNotFound(): AppError {
  return new AppError(
    409,
    'SHIFT_CLOSE_NOT_FOUND',
    'El turno está cerrado pero no tiene una foto de cierre asociada.',
  );
}

export function responsibleNotAuthorized(): AppError {
  return new AppError(
    404,
    'SHIFT_RESPONSIBLE_NOT_FOUND',
    'El responsable debe ser miembro activo del establecimiento.',
  );
}

export function establishmentNotFound(): AppError {
  return new AppError(
    404,
    'ESTABLISHMENT_NOT_FOUND',
    'El establecimiento no existe.',
  );
}
