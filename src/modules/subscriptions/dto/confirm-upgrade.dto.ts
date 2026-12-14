import { ApiProperty } from '@nestjs/swagger';
import { Equals, IsBoolean, IsUUID } from 'class-validator';

export class ConfirmUpgradeDto {
  @ApiProperty({
    type: String,
    format: 'uuid',
    description: 'Cotización devuelta por `upgrade-quote`.',
  })
  @IsUUID('4')
  quoteId!: string;

  @ApiProperty({
    description:
      'Confirmación explícita del importe cotizado. Sin `true` la cotización no se activa.',
    example: true,
  })
  @IsBoolean()
  @Equals(true)
  confirmed!: boolean;
}
