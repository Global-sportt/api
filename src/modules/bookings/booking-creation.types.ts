import type { PaymentMethod } from '@prisma/client';
import type { GeneratedSlot } from '@/modules/spaces/slot-generator.types';

/**
 * Franja resuelta contra el horario generado del día local. El precio y la
 * moneda salen siempre de la franja, nunca del cuerpo de la petición.
 */
export interface ResolvedSlot {
  spaceId: string;
  establishmentId: string;
  startsAtIso: string;
  endsAtIso: string;
  startsAt: Date;
  endsAt: Date;
  totalMinor: bigint;
  currency: string;
  timezone: string;
  localDate: string;
  allSlots: GeneratedSlot[];
}

/** Código ya validado contra la sede; el reclamo real ocurre en la tx. */
export interface BookingDiscountClaim {
  id: string;
  code: string;
  percentage: number;
}

/**
 * Todo lo que necesita el alta de una reserva después de resolver la franja.
 * La sede, la cancha, el rango y el importe viajan en `resolved`: repetirlos
 * aquí permitía que ambos valores divergieran.
 *
 * El código de descuento viaja sin resolver: el alta lo valida justo antes de
 * insertar, para que una petición idéntica que gane la carrera pueda
 * responderse con su propia reserva en vez de con el conflicto del código.
 */
export interface InsertBookingInput {
  actorId: string;
  playerId: string;
  paymentMethod: PaymentMethod;
  idempotencyKey: string | null;
  requestHash: string | null;
  resolved: ResolvedSlot;
  discountCode: string | null;
}
