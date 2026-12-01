import { BookingStatus, PaymentMethod } from '@prisma/client';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsUUID } from 'class-validator';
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
}
