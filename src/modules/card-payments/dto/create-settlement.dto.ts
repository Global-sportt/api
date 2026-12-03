import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsArray, IsOptional, IsUUID } from 'class-validator';

/**
 * Empty body today: the batch takes every approved payment that is not yet in a
 * settlement. The optional list exists so a caller can settle a subset without
 * a second endpoint, and it is validated to keep foreign ids out of the batch.
 */
export class CreateSettlementDto {
  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    description:
      'Pagos concretos a liquidar. Si se omite, entran todos los aprobados sin liquidar.',
  })
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  paymentIds?: string[];
}
