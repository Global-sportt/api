import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';

export class CreateCreditDto {
  @ApiProperty({
    format: 'uuid',
    description:
      'Reserva de la sede que se convierte en cuenta por cobrar. El valor sale de `booking.totalMinor`; el cliente no puede enviarlo.',
  })
  @IsUUID(undefined, { message: 'bookingId debe ser un UUID.' })
  bookingId!: string;
}
