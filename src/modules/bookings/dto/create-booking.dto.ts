import { PaymentMethod } from '@prisma/client';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEnum,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
} from 'class-validator';
import { DISCOUNT_CODE_PATTERN } from '@/modules/discounts/discount-code';

export class CreateBookingDto {
  @ApiProperty({
    format: 'uuid',
    description: 'Cancha que se quiere reservar.',
  })
  @IsUUID()
  spaceId!: string;

  @ApiProperty({
    description: 'Método de pago elegido por el jugador.',
    enum: PaymentMethod,
    enumName: 'PaymentMethod',
    example: PaymentMethod.cash,
  })
  @IsEnum(PaymentMethod)
  paymentMethod!: PaymentMethod;

  @ApiProperty({
    format: 'date-time',
    description: 'Inicio de la franja (ISO-8601).',
    example: '2026-11-28T14:00:00.000Z',
  })
  @IsISO8601({ strict: true })
  startsAt!: string;

  @ApiProperty({
    format: 'date-time',
    description: 'Fin de la franja (ISO-8601).',
    example: '2026-11-28T15:00:00.000Z',
  })
  @IsISO8601({ strict: true })
  endsAt!: string;

  @ApiPropertyOptional({
    description:
      'Código de descuento de la misma sede. Es opcional; el servidor valida vigencia y lo consume una sola vez. El importe base siempre lo calcula el servidor.',
    example: 'VERANO10',
    maxLength: 32,
  })
  @IsOptional()
  @IsString()
  @Length(3, 32)
  @Matches(DISCOUNT_CODE_PATTERN, {
    message:
      'El código debe empezar por letra o número y solo admite letras, números, guiones y guiones bajos.',
  })
  discountCode?: string;
}
