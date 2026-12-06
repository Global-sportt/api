import { BookingStatus } from '@prisma/client';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  Min,
} from 'class-validator';
import {
  BOOKINGS_LIST_DEFAULT_LIMIT,
  BOOKINGS_LIST_MAX_LIMIT,
} from '@/modules/bookings/bookings.constants';

const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export class ListBookingsQueryDto {
  @IsOptional()
  @IsEnum(BookingStatus)
  status?: BookingStatus;

  @IsOptional()
  @IsUUID()
  spaceId?: string;

  /**
   * Optional narrowing filter. On `/me` it is ANDed with the forced
   * `playerId = principal.id`, so it can only return an empty list for another
   * player, never widen the scope.
   */
  @IsOptional()
  @IsUUID()
  playerId?: string;

  /**
   * Optional local-day filter (YYYY-MM-DD). Only the tenant listing
   * (`GET /establishments/:id/bookings`) applies it, using the establishment
   * timezone. `/me` ignores it on purpose: a player can have bookings in
   * several timezones, so there is no single local day to filter by.
   */
  @IsOptional()
  @Matches(DATE_ONLY_PATTERN, {
    message: 'date debe tener el formato YYYY-MM-DD.',
  })
  date?: string;

  @ApiPropertyOptional({
    description: `Máximo de reservas por página (1–${BOOKINGS_LIST_MAX_LIMIT}).`,
    minimum: 1,
    maximum: BOOKINGS_LIST_MAX_LIMIT,
    default: BOOKINGS_LIST_DEFAULT_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'limit debe ser un entero.' })
  @Min(1, { message: 'limit debe ser mayor o igual a 1.' })
  @Max(BOOKINGS_LIST_MAX_LIMIT, {
    message: `limit no puede superar ${BOOKINGS_LIST_MAX_LIMIT}.`,
  })
  limit?: number;

  @ApiPropertyOptional({
    description: 'Cursor opaco para la página siguiente (campo `nextCursor`).',
  })
  @IsOptional()
  @IsString()
  cursor?: string;
}
