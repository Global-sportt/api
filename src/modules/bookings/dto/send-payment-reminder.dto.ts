import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { PAYMENT_REMINDER_MESSAGE_MAX_LEN } from '../payment-reminder-message';

/** Cuerpo opcional del recordatorio push de cobro. */
export class SendPaymentReminderDto {
  @ApiPropertyOptional({
    description:
      'Plantilla con variables {{codigo}}, {{cancha}}, {{sede}}, {{fecha}}, {{monto}}. Si se omite, usa la plantilla guardada de la sede.',
    maxLength: PAYMENT_REMINDER_MESSAGE_MAX_LEN,
  })
  @IsOptional()
  @IsString()
  @MaxLength(PAYMENT_REMINDER_MESSAGE_MAX_LEN)
  message?: string;
}