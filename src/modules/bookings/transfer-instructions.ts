import { BookingStatus, PaymentMethod } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';

type TransferBooking = {
  paymentMethod: PaymentMethod;
  status: BookingStatus;
  expiresAt: Date | null;
  transferKeySnapshot: string | null;
};

/** Called only after ownership and authorization have been verified. */
export function transferKeyForActiveBooking(row: TransferBooking): string {
  if (row.paymentMethod !== PaymentMethod.transfer) {
    throw new AppError(409, 'PAYMENT_METHOD_NOT_TRANSFER', 'La reserva no se paga por transferencia.');
  }
  if (row.status !== BookingStatus.pending_payment && row.status !== BookingStatus.confirmed) {
    throw new AppError(409, 'BOOKING_NOT_PENDING_PAYMENT', 'La reserva no está activa para recibir instrucciones de transferencia.');
  }
  if (row.status === BookingStatus.pending_payment && row.expiresAt !== null && row.expiresAt.getTime() <= Date.now()) {
    throw new AppError(409, 'BOOKING_EXPIRED', 'El hold de la reserva expiró.');
  }
  if (!row.transferKeySnapshot) {
    throw new AppError(409, 'TRANSFER_KEY_NOT_AVAILABLE', 'La reserva no tiene una llave de transferencia asociada.');
  }
  return row.transferKeySnapshot;
}
