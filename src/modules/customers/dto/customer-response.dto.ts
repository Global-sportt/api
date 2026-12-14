import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * A player with at least one non-cancelled booking at the establishment.
 *
 * `bookingsCount` and `totalSpentMinor` exclude cancelled bookings;
 * `lastBookingAt` is the latest booking start among them.
 */
export class EstablishmentCustomerDto {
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
    type: String,
    nullable: true,
    description: 'Teléfono del perfil del jugador (WhatsApp).',
  })
  phone!: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: 500,
    description:
      'Foto de perfil que el cliente cargó en el portal (`me/profile`). Null si no la definió; la ficha la usa como avatar.',
  })
  avatarUrl!: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      'Fecha de nacimiento del cliente en formato YYYY-MM-DD (la misma que el cliente edita en `me/profile`). Null si no la definió.',
  })
  birthDate!: string | null;

  @ApiProperty({
    example: 4,
    description:
      'Cantidad de reservas no canceladas del cliente en el establecimiento.',
  })
  bookingsCount!: number;
  @ApiProperty({
    example: '200000',
    description:
      'Acumulado (valor final guardado, en minor units) de las reservas no canceladas del cliente en la sede.',
  })
  totalSpentMinor!: string;

  @ApiProperty({
    example: 'COP',
    description: 'Moneda del establecimiento para `totalSpentMinor`.',
  })
  currency!: string;

  @ApiProperty({
    format: 'date-time',
    description: 'Inicio de la reserva más reciente del cliente en la sede.',
  })
  lastBookingAt!: string;
}
