import { PaymentMethod } from '@prisma/client';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsISO8601,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';

export class RecordCreditPaymentDto {
  @ApiProperty({
    description:
      'Importe del abono en unidades menores (entero positivo). Si iguala el saldo, el crédito se cierra en la misma transacción.',
    example: 5000000,
    minimum: 1,
  })
  @Type(() => Number)
  @IsInt({ message: 'amountMinor debe ser un entero.' })
  @Min(1, { message: 'amountMinor debe ser mayor o igual a 1.' })
  amountMinor!: number;

  @ApiProperty({
    enum: PaymentMethod,
    description: 'Método con el que se recibió el abono.',
  })
  @IsEnum(PaymentMethod, { message: 'paymentMethod inválido.' })
  paymentMethod!: PaymentMethod;

  @ApiPropertyOptional({
    format: 'date-time',
    description:
      'Momento del abono. Por defecto, el instante en que se registra. Se usa para el historial y la conciliación.',
  })
  @IsOptional()
  @IsISO8601({}, { message: 'paidAt debe ser una fecha ISO 8601.' })
  paidAt?: string;

  @ApiPropertyOptional({
    description: 'Nota operativa del abono.',
    maxLength: 500,
  })
  @IsOptional()
  @IsString({ message: 'note debe ser texto.' })
  @MaxLength(500, { message: 'note no puede superar 500 caracteres.' })
  note?: string;
}
