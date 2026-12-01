import { ApiProperty } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

/**
 * Rotación de la llave de transferencias.
 *
 * `null` o una cadena vacía la limpian. El servicio rechaza un body sin la
 * propiedad para que un PUT vacío no borre la llave por accidente.
 */
export class UpdateTransferKeyDto {
  @ApiProperty({
    example: '**** **** **** 1234',
    description:
      'Llave de transferencias (4 a 120 caracteres). Un valor vacío o null la limpia.',
    maxLength: 120,
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  transferKey?: string | null;
}
