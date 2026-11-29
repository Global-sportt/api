import { BookingNoticeStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, Max, Min } from 'class-validator';

/** Optional filters for the internal booking notice inbox. */
export class ListBookingNoticesQueryDto {
  @IsOptional()
  @IsEnum(BookingNoticeStatus)
  status?: BookingNoticeStatus;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
