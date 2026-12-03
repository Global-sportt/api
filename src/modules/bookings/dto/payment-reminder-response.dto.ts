import { ApiProperty } from '@nestjs/swagger';

export class PaymentReminderResponseDto {
  @ApiProperty({ format: 'uuid' })
  bookingId!: string;

  @ApiProperty()
  publicCode!: string;

  @ApiProperty({ format: 'date-time' })
  sentAt!: string;

  @ApiProperty({
    format: 'date-time',
    description: 'Próximo instante en que el tenant puede reenviar el recordatorio.',
  })
  nextAllowedAt!: string;
}