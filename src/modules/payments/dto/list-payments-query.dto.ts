import { BookingStatus, PaymentMethod } from '@prisma/client';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  Min,
} from 'class-validator';
import {
  PAYMENTS_MOVEMENTS_DEFAULT_LIMIT,
  PAYMENTS_MOVEMENTS_MAX_LIMIT,
} from '@/modules/payments/payments.constants';
import { PaymentsPeriodQueryDto } from './payments-period-query.dto';

export class ListPaymentsQueryDto extends PaymentsPeriodQueryDto {
  @ApiPropertyOptional({
    enum: BookingStatus,
    description: 'Filtra por estado; las canceladas se incluyen por defecto.',
  })
  @IsOptional()
  @IsEnum(BookingStatus)
  status?: BookingStatus;

  @ApiPropertyOptional({
    enum: PaymentMethod,
    description: 'Filtra por método de pago.',
  })
  @IsOptional()
  @IsEnum(PaymentMethod)
  paymentMethod?: PaymentMethod;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Filtra por cancha del establecimiento.',
  })
  @IsOptional()
  @IsUUID()
  spaceId?: string;

  @ApiPropertyOptional({
    description: `Máximo de movimientos por página (1–${PAYMENTS_MOVEMENTS_MAX_LIMIT}).`,
    minimum: 1,
    maximum: PAYMENTS_MOVEMENTS_MAX_LIMIT,
    default: PAYMENTS_MOVEMENTS_DEFAULT_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'limit debe ser un entero.' })
  @Min(1, { message: 'limit debe ser mayor o igual a 1.' })
  @Max(PAYMENTS_MOVEMENTS_MAX_LIMIT, {
    message: `limit no puede superar ${PAYMENTS_MOVEMENTS_MAX_LIMIT}.`,
  })
  limit?: number;

  @ApiPropertyOptional({
    description:
      'Cursor opaco para la página siguiente (devuelto en `nextCursor`).',
  })
  @IsOptional()
  @IsString()
  cursor?: string;

  @ApiPropertyOptional({
    description:
      'Si es true, incluye `summary` (mismo contrato que GET .../payments/summary) en la respuesta de recaudo.',
  })
  @IsOptional()
  @Transform(({ value }) => {
    if (value === true || value === 'true' || value === '1') return true;
    if (value === false || value === 'false' || value === '0') return false;
    return value;
  })
  @IsBoolean({ message: 'includeSummary debe ser true o false.' })
  includeSummary?: boolean;
}
