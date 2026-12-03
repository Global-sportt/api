import { ApiProperty } from '@nestjs/swagger';

export class PaymentLinkEmailResponseDto {
  @ApiProperty({ format: 'uuid' })
  bookingId!: string;

  @ApiProperty()
  publicCode!: string;

  @ApiProperty({ format: 'date-time' })
  sentAt!: string;

  @ApiProperty({
    format: 'date-time',
    description: 'Próximo instante en que el tenant puede reenviar el correo.',
  })
  nextAllowedAt!: string;

  @ApiProperty({
    description: 'Correo del jugador al que se envió el enlace (enmascarado en auditoría).',
  })
  sentToEmail!: string;
}