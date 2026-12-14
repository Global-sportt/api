import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';

/** Opciones del buzón de avisos de cierre diario. */
export class ListDayCloseNoticesQueryDto {
  /** Máximo de avisos devueltos (por defecto 50). */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
