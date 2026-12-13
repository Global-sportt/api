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
    description:
      'Inicio elegido de la reserva (ISO-8601). Debe coincidir con el inicio de una franja generada por la grilla y el día debe estar habilitado.',
    example: '2026-11-28T14:00:00.000Z',
  })
  @IsISO8601({ strict: true })
  startsAt!: string;

  @ApiProperty({
    format: 'date-time',
    description:
      'Fin elegido de la reserva (ISO-8601). Debe ser posterior al inicio y coincidir con el fin de una franja generada. Si abarca varias franjas consecutivas, el servidor suma sus precios y conserva la duración exacta.',
    example: '2026-11-28T16:00:00.000Z',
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
