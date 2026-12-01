import { BookingStatus, PaymentMethod } from '@prisma/client';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * Documented response of `GET /me/bookings/:id/transfer-instructions`.
 *
 * The key is the snapshot frozen when the booking was created, so rotating the
 * establishment key later never changes this payload.
 */
export class TransferInstructionsResponseDto {
  @ApiProperty({ format: 'uuid' })
  bookingId!: string;

  @ApiProperty({ example: 'BK0123456789ABCDEF0123' })
  publicCode!: string;

  @ApiProperty({ enum: PaymentMethod, enumName: 'PaymentMethod' })
  paymentMethod!: PaymentMethod;

  @ApiProperty({ enum: BookingStatus, enumName: 'BookingStatus' })
  status!: BookingStatus;

  @ApiProperty({ example: '25000' })
  totalMinor!: string;

  @ApiProperty({ example: 'COP' })
  currency!: string;

  @ApiPropertyOptional({
    format: 'date-time',
    nullable: true,
    description: 'Vencimiento del hold de pago; null si no aplica.',
  })
  expiresAt!: string | null;

  @ApiProperty({
    example: '**** **** **** 1234',
    description:
      'Llave de transferencias del dueño, congelada al crear la reserva.',
  })
  transferKey!: string;
}
