import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsString, MaxLength, MinLength } from 'class-validator';

/**
 * Alta de una noticia.
 *
 * El mismo cuerpo sirve para la noticia general (ruta del Maestro) y para la de
 * una sede: la diferencia es la ruta, no el cuerpo. El título y el texto se
 * recortan antes de validar para que un espacio de más no cuente como
 * contenido.
 */
export class CreateNewsDto {
  @ApiProperty({
    description: 'Titular de la noticia (3–160 caracteres).',
    minLength: 3,
    maxLength: 160,
  })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString({ message: 'title debe ser texto.' })
  @MinLength(3, { message: 'title debe tener al menos 3 caracteres.' })
  @MaxLength(160, { message: 'title no puede superar 160 caracteres.' })
  title!: string;

  @ApiProperty({
    description: 'Cuerpo de la noticia (1–5000 caracteres).',
    minLength: 1,
    maxLength: 5000,
  })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString({ message: 'body debe ser texto.' })
  @MinLength(1, { message: 'body no puede estar vacío.' })
  @MaxLength(5000, { message: 'body no puede superar 5000 caracteres.' })
  body!: string;
}
