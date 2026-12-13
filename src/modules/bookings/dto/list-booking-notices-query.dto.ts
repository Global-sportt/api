import { BookingNoticeStatus } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsEnum, IsInt, IsOptional, Max, Min } from 'class-validator';

/** Optional filters for the internal booking notice inbox. */
export class ListBookingNoticesQueryDto {
  @IsOptional()
  @IsEnum(BookingNoticeStatus)
  status?: BookingNoticeStatus;

  /** Solo avisos sin leer (`readAt = null`). */
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  unread?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
