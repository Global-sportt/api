import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, Matches } from 'class-validator';
import {
  REPORT_MONTH_EXAMPLE,
  REPORT_MONTH_PATTERN,
} from '../reports.constants';

/**
 * Month selector for the establishment monthly report.
 *
 * `YYYY-MM` in the establishment timezone. When omitted the service uses the
 * current local month of the establishment, never the server month. The regex
 * rejects malformed values early; a real calendar month is verified by both
 * the regex (`01`–`12`) and the service.
 */
export class MonthlyReportQueryDto {
  @ApiPropertyOptional({
    example: REPORT_MONTH_EXAMPLE,
    description:
      'Mes local de la sede en formato YYYY-MM. Por defecto, el mes actual en la zona horaria de la sede.',
  })
  @IsOptional()
  @Matches(REPORT_MONTH_PATTERN, {
    message: 'month debe tener formato YYYY-MM.',
  })
  month?: string;
}
