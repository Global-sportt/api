import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { EventNotificationType } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsOptional,
  Max,
  Min,
} from 'class-validator';

export const NOTIFICATIONS_DEFAULT_LIMIT = 50;
export const NOTIFICATIONS_MAX_LIMIT = 100;

export class ListEventNotificationsQueryDto {
  @ApiPropertyOptional({
    description: 'Si es true, solo devuelve avisos sin leer.',
    example: false,
  })
  @IsOptional()
  @Transform(({ value }) => {
    if (value === true || value === 'true') return true;
    if (value === false || value === 'false') return false;
    return value;
  })
  @IsBoolean()
  unreadOnly?: boolean;

  @ApiPropertyOptional({
    example: NOTIFICATIONS_DEFAULT_LIMIT,
    minimum: 1,
    maximum: NOTIFICATIONS_MAX_LIMIT,
    default: NOTIFICATIONS_DEFAULT_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(NOTIFICATIONS_MAX_LIMIT)
  limit?: number;
}

export class EventNotificationDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ enum: EventNotificationType })
  type!: EventNotificationType;

  @ApiProperty({ example: 'Solicitud para unirse a tu equipo' })
  title!: string;

  @ApiProperty({
    example: 'Un jugador solicitó unirse a Los Cóndores.',
  })
  body!: string;

  @ApiProperty({ format: 'uuid' })
  competitionId!: string;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  teamId!: string | null;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  readAt!: string | null;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;
}
