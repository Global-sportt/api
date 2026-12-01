import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, Matches } from 'class-validator';

const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Period selector shared by the payment ledger and its summary.
 *
 * `from` and `to` are inclusive local calendar days in the establishment
 * timezone. The service validates real dates, `from <= to` and the 366-day
 * ceiling; the regex only rejects malformed values early.
 */
export class PaymentsPeriodQueryDto {
  @ApiPropertyOptional({
    example: '2026-11-01',
    description:
      'Fecha inicial inclusive (YYYY-MM-DD, zona horaria del establecimiento). Por defecto, el día 1 del mes de `to`.',
  })
  @IsOptional()
  @Matches(DATE_ONLY_PATTERN, {
    message: 'from debe tener formato YYYY-MM-DD.',
  })
  from?: string;

  @ApiPropertyOptional({
    example: '2026-11-28',
    description:
      'Fecha final inclusive (YYYY-MM-DD, zona horaria del establecimiento). Por defecto, el día local actual.',
  })
  @IsOptional()
  @Matches(DATE_ONLY_PATTERN, {
    message: 'to debe tener formato YYYY-MM-DD.',
  })
  to?: string;
}
