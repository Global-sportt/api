import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsOptional,
  IsString,
  IsUUID,
  Length,
} from 'class-validator';

export class CreateCompetitionGroupDto {
  @ApiProperty({ example: 'Grupo A', minLength: 1, maxLength: 60 })
  @IsString()
  @Length(1, 60)
  name!: string;

  @ApiPropertyOptional({
    example: 'grupos',
    default: 'grupos',
    description: 'Fase de la competencia a la que pertenece el grupo.',
  })
  @IsOptional()
  @IsString()
  @Length(1, 40)
  phase?: string;
}

export class UpdateCompetitionGroupDto {
  @ApiPropertyOptional({ example: 'Grupo B', minLength: 1, maxLength: 60 })
  @IsOptional()
  @IsString()
  @Length(1, 60)
  name?: string;

  @ApiPropertyOptional({ example: 'semifinal', minLength: 1, maxLength: 40 })
  @IsOptional()
  @IsString()
  @Length(1, 40)
  phase?: string;
}

export class AssignGroupDto {
  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    description: 'Equipos que se mueven al grupo.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(64)
  @IsUUID(undefined, { each: true })
  teamIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    description: 'Inscripciones individuales que se mueven al grupo.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(64)
  @IsUUID(undefined, { each: true })
  registrationIds?: string[];
}

export class ListGroupsQueryDto {
  @ApiPropertyOptional({ example: 'grupos', maxLength: 40 })
  @IsOptional()
  @IsString()
  @Length(1, 40)
  phase?: string;
}

/**
 * El DTO exige al menos una de las dos listas; la comprobación vive en el
 * servicio porque `class-validator` no expresa "una u otra" sin un validador
 * personalizado y el mensaje de error debe nombrar ambas opciones.
 */
export const ASSIGN_GROUP_MIN_ITEMS = 1;
export const ASSIGN_GROUP_MAX_ITEMS = 64;
export const ASSIGN_GROUP_ARRAY_MIN = ArrayMinSize(ASSIGN_GROUP_MIN_ITEMS);
