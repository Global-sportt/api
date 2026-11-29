import { ApiProperty } from '@nestjs/swagger';

/**
 * A player with at least one non-cancelled booking at the establishment.
 *
 * `bookingsCount` counts the non-cancelled bookings of that player at the
 * establishment; `lastBookingAt` is the latest non-cancelled booking start.
 * Cancelled bookings are excluded from both. The list is sorted by
 * `bookingsCount` desc, `lastBookingAt` desc, `id` asc, and `rank` is the
 * 1-based position in the returned page.
 */
export class EstablishmentCustomerDto {
  @ApiProperty({
    example: 1,
    description:
      'Posición del cliente en el ranking (1 = más reservas). Con `limit` rankea la página devuelta (top-N).',
  })
  rank!: number;

  @ApiProperty({
    format: 'uuid',
    description: 'Id del usuario (jugador).',
  })
  id!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Nombre visible del perfil, o null si no lo definió.',
  })
  displayName!: string | null;

  @ApiProperty({ description: 'Correo del usuario.' })
  email!: string;

  @ApiProperty({
    example: 4,
    description:
      'Cantidad de reservas no canceladas del cliente en el establecimiento.',
  })
  bookingsCount!: number;

  @ApiProperty({
    format: 'date-time',
    description:
      'Inicio de la reserva no cancelada más reciente del cliente en la sede.',
  })
  lastBookingAt!: string;
}
