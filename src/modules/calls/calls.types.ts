/** Adhesión de un jugador a la convocatoria. */
export interface CallParticipantResponse {
  userId: string;
  joinedAt: string;
}

/**
 * Convocatoria con su estado de cupos.
 *
 * `slots` son los cupos totales para acompañantes; `joinedCount` son las
 * adhesiones actuales y `remainingSlots` lo que queda. El organizador no
 * ocupa cupo.
 */
export interface CallResponse {
  id: string;
  establishmentId: string;
  bookingId: string;
  createdByUserId: string;
  description: string;
  slots: number;
  status: 'open' | 'closed' | 'cancelled';
  joinedCount: number;
  remainingSlots: number;
  createdAt: string;
  participants: CallParticipantResponse[];
}
