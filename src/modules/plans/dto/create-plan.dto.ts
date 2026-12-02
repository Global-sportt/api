import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsIn,
  IsString,
  Length,
  ValidateNested,
} from 'class-validator';
import { CAPABILITY_CODES } from '@/common/plans/capabilities';

/** Un beneficio del plan: texto visible + capacidad que enciende. */
export class CreatePlanBenefitDto {
  @ApiProperty({
    example: 'Crear competencias, inscripciones y tablas de posiciones',
    description: 'Texto que se muestra al usuario.',
    minLength: 3,
    maxLength: 160,
  })
  @IsString()
  @Length(3, 160)
  label!: string;

  @ApiProperty({
    enum: CAPABILITY_CODES,
    example: 'eventos.gestionar',
    description:
      'Capacidad de la aplicación que enciende el beneficio. Debe existir en el catálogo.',
  })
  @IsString()
  @IsIn([...CAPABILITY_CODES], {
    message: `capability debe ser una del catálogo: ${CAPABILITY_CODES.join(', ')}.`,
  })
  capability!: string;
}

export class CreatePlanDto {
  @ApiProperty({
    example: 'Plan competencias',
    description:
      'Nombre visible del plan. El identificador estable se deriva de este nombre.',
    minLength: 3,
    maxLength: 80,
  })
  @IsString()
  @Length(3, 80)
  name!: string;

  @ApiProperty({
    type: [CreatePlanBenefitDto],
    minItems: 1,
    description:
      'Al menos un beneficio. No se admiten dos beneficios con la misma capacidad.',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CreatePlanBenefitDto)
  benefits!: CreatePlanBenefitDto[];
}
