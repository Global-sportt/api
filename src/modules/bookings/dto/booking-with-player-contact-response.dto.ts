import { ApiProperty } from '@nestjs/swagger';
import { BookingStatus, PaymentMethod } from '@prisma/client';

/**
 * Reserva del tenant leída vía `get_booking_with_player_contact` (contacto del jugador).
 * No sustituye el contrato del listado GET `/establishments/:id/bookings`.
 */
export class BookingWithPlayerContactResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  publicCode!: string;

  @ApiProperty({ format: 'uuid' })
  establishmentId!: string;

  @ApiProperty({ format: 'uuid' })
  spaceId!: string;

  @ApiProperty({ format: 'uuid', description: 'Id del usuario jugador.' })
  playerId!: string;

  @ApiProperty({ format: 'uuid' })
  createdByUserId!: string;

  @ApiProperty({ format: 'date-time' })
  startsAt!: string;

  @ApiProperty({ format: 'date-time' })
  endsAt!: string;

  @ApiProperty({ enum: BookingStatus })
  status!: BookingStatus;

  @ApiProperty({ enum: PaymentMethod })
  paymentMethod!: PaymentMethod;

  @ApiProperty({ description: 'Total en unidades menores, como cadena decimal.' })
  totalMinor!: string;

  @ApiProperty()
  currency!: string;

  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  expiresAt!: string | null;

  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  lastPaymentReminderAt!: string | null;

  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  lastPaymentLinkEmailAt!: string | null;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ format: 'date-time' })
  updatedAt!: string;

  @ApiProperty({ description: 'Correo del jugador de la reserva.' })
  playerEmail!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Celular del perfil del jugador (WhatsApp).',
  })
  playerPhone!: string | null;
}