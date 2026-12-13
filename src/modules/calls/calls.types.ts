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

/**
 * Convocatoria en el listado abierto.
 *
 * Sin datos personales: no viaja `bookingId`, ni `createdByUserId`, ni la
 * identidad de los participantes. `joinedByMe` y `organizedByMe` describen al
 * solicitante, no a terceros, y le sirven a la app para no ofrecer "adherirme"
 * en su propia convocatoria o donde ya está.
 */
export interface CallSummaryResponse {
  id: string;
  establishmentId: string;
  description: string;
  slots: number;
  status: 'open' | 'closed' | 'cancelled';
  joinedCount: number;
  remainingSlots: number;
  createdAt: string;
  joinedByMe: boolean;
  organizedByMe: boolean;
}

/** Página de convocatorias abiertas con cursor opaco. */
export interface CallSummaryPageResponse {
  items: CallSummaryResponse[];
  nextCursor: string | null;
  hasMore: boolean;
}
