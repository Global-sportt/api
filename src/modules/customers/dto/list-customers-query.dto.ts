import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import {
  CUSTOMERS_DEFAULT_LIMIT,
  CUSTOMERS_MAX_LIMIT,
} from '@/modules/customers/customers.constants';

export class ListCustomersQueryDto {
  @ApiPropertyOptional({
    description: `Cantidad máxima de clientes a devolver (1–${CUSTOMERS_MAX_LIMIT}).`,
    example: CUSTOMERS_DEFAULT_LIMIT,
    minimum: 1,
    maximum: CUSTOMERS_MAX_LIMIT,
    default: CUSTOMERS_DEFAULT_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'limit debe ser un entero.' })
  @Min(1, { message: 'limit debe ser mayor o igual a 1.' })
  @Max(CUSTOMERS_MAX_LIMIT, {
    message: `limit no puede superar ${CUSTOMERS_MAX_LIMIT}.`,
  })
  limit?: number;
}
