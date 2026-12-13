import { AppError } from '@/common/errors/app-error';

/**
 * Errores del chat. Los códigos son estables: el portal los traduce a mensajes
 * y a la acción de UI correspondiente (ver `/tmp/cu-chat.md`).
 */
export function chatThreadNotFound(): AppError {
  return new AppError(
    404,
    'CHAT_THREAD_NOT_FOUND',
    'El hilo de chat no existe o no pertenece a tu sede.',
  );
}

export function chatBookingNotFound(): AppError {
  return new AppError(
    404,
    'CHAT_BOOKING_NOT_FOUND',
    'La reserva no existe en esta sede o no pertenece al cliente indicado.',
  );
}

export function chatClientNotFound(): AppError {
  return new AppError(
    404,
    'CHAT_CLIENT_NOT_FOUND',
    'El cliente no existe.',
  );
}

export function chatEstablishmentNotFound(): AppError {
  return new AppError(
    404,
    'ESTABLISHMENT_NOT_FOUND',
    'El establecimiento no existe.',
  );
}

export function chatSendForbidden(): AppError {
  return new AppError(
    403,
    'CHAT_SEND_FORBIDDEN',
    'Solo el responsable de la reserva o el dueño de la sede pueden responder en este hilo.',
  );
}

export function chatThreadReadonly(): AppError {
  return new AppError(
    409,
    'CHAT_THREAD_READ_ONLY',
    'La reserva está finalizada o cancelada: el hilo es de solo lectura.',
  );
}

export function chatMessageInvalid(message: string): AppError {
  return new AppError(400, 'VALIDATION_ERROR', message, [
    { field: 'body', constraints: [message] },
  ]);
}

export function chatMessageNotFound(): AppError {
  return new AppError(
    404,
    'CHAT_MESSAGE_NOT_FOUND',
    'El mensaje no existe o no pertenece a este hilo.',
  );
}
