import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsISO8601, IsNotEmpty, IsOptional, IsString, Length } from 'class-validator';

export class MarkSettlementPaidDto {
  @ApiProperty({
    description: 'Referencia bancaria o del comprobante de la transferencia.',
    example: 'TRF-2026-000123',
  })
  @IsString()
  @IsNotEmpty()
  @Length(3, 120)
  reference!: string;

  @ApiPropertyOptional({
    format: 'date-time',
    description: 'Fecha del pago. Por defecto, el momento de la confirmación.',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  paidAt?: string;
}
