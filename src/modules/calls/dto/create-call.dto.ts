import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsInt, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';

export const CALL_SLOTS_MIN = 1;
export const CALL_SLOTS_MAX = 50;

/**
 * Alta de una convocatoria sobre una reserva propia.
 *
 * Descripción y cupos son obligatorios: sin cupos no hay convocatoria que
 * llenar y sin descripción el jugador no sabe a qué se apunta. Los cupos son
 * para acompañantes y no cuentan al organizador.
 */
export class CreateCallDto {
  @ApiProperty({
    description: 'Descripción de la convocatoria (10–1000 caracteres).',
    minLength: 10,
    maxLength: 1000,
  })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString({ message: 'description debe ser texto.' })
  @MinLength(10, { message: 'description debe tener al menos 10 caracteres.' })
  @MaxLength(1000, { message: 'description no puede superar 1000 caracteres.' })
  description!: string;

  @ApiProperty({
    description: `Cupos para acompañantes (${CALL_SLOTS_MIN}–${CALL_SLOTS_MAX}).`,
    minimum: CALL_SLOTS_MIN,
    maximum: CALL_SLOTS_MAX,
  })
  @Type(() => Number)
  @IsInt({ message: 'slots debe ser un entero.' })
  @Min(CALL_SLOTS_MIN, { message: `slots debe ser mayor o igual a ${CALL_SLOTS_MIN}.` })
  @Max(CALL_SLOTS_MAX, { message: `slots no puede superar ${CALL_SLOTS_MAX}.` })
  slots!: number;
}
