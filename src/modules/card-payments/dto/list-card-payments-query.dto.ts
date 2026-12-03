import { CardPaymentStatus } from '@prisma/client';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsIn, IsOptional } from 'class-validator';

export class ListCardPaymentsQueryDto {
  @ApiPropertyOptional({
    enum: CardPaymentStatus,
    description: 'Filtra por estado del pago con tarjeta.',
  })
  @IsOptional()
  @IsEnum(CardPaymentStatus)
  status?: CardPaymentStatus;

  @ApiPropertyOptional({
    enum: ['pending', 'paid'],
    description:
      '`pending` son los pagos aprobados que aún no entran en una liquidación; `paid` los que ya fueron pagados a la sede.',
  })
  @IsOptional()
  @IsIn(['pending', 'paid'])
  settlement?: 'pending' | 'paid';
}
