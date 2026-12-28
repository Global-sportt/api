import { Type } from 'class-transformer';
import {
  IsInt,
  IsLatitude,
  IsLongitude,
  IsNumber,
  IsOptional,
  Max,
  Min,
} from 'class-validator';

/** Radio con el que se considera una sede «cerca» cuando no se pide otro. */
export const NEARBY_RADIUS_KM = 25;
/** Tope del radio: más allá de esto ya no es «cerca de mí». */
export const MAX_RADIUS_KM = 200;

/**
 * Parámetros del feed de sedes del usuario.
 *
 * `latitude`/`longitude` son opcionales y siempre viajan juntos: con ellos el
 * feed se acota a las sedes cercanas (`radiusKm`, 25 km por defecto); sin ellos
 * se acota a la ciudad de registro del perfil. `page`/`pageSize` son el mismo
 * contrato del catálogo público (12 por defecto, 48 como máximo).
 */
export class ListMyVenuesQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsLatitude()
  latitude?: number;

  @IsOptional()
  @Type(() => Number)
  @IsLongitude()
  longitude?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 1 })
  @Min(1)
  @Max(MAX_RADIUS_KM)
  radiusKm?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(48)
  pageSize?: number;
}
