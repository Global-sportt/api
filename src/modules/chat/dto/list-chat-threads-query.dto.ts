import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';
import {
  CHAT_LIST_DEFAULT_LIMIT,
  CHAT_LIST_MAX_LIMIT,
} from '../chat.constants';

/** Filtros de la bandeja de la sede. */
export class ListChatThreadsQueryDto {
  @IsOptional()
  @IsIn(['pending', 'all'])
  filter?: 'pending' | 'all';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(CHAT_LIST_MAX_LIMIT)
  limit?: number = CHAT_LIST_DEFAULT_LIMIT;
}
