import { PaymentMethod } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsDateString,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { DATE_ONLY_PATTERN } from '@/modules/bookings/dto/day-close.dto';
import { SHIFT_TIME_PATTERN } from '../shift-time';

export class CreateShiftDto {
  @Matches(DATE_ONLY_PATTERN, {
    message: 'date debe tener formato YYYY-MM-DD.',
  })
  @IsDateString({ strict: true, strictSeparator: true })
  date!: string;

  @Matches(SHIFT_TIME_PATTERN, {
    message: 'startTime debe tener formato HH:MM.',
  })
  startTime!: string;

  @Matches(SHIFT_TIME_PATTERN, {
    message: 'endTime debe tener formato HH:MM (24:00 solo como fin).',
  })
  endTime!: string;

  @IsUUID()
  responsibleUserId!: string;

  /** Unidades menores. Si se omite, la caja abre en 0. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  openingCashMinor?: number;
}

export class ListShiftsQueryDto {
  @Matches(DATE_ONLY_PATTERN, {
    message: 'from debe tener formato YYYY-MM-DD.',
  })
  @IsDateString({ strict: true, strictSeparator: true })
  from!: string;

  @Matches(DATE_ONLY_PATTERN, {
    message: 'to debe tener formato YYYY-MM-DD.',
  })
  @IsDateString({ strict: true, strictSeparator: true })
  to!: string;
}

export class ShiftAdjustmentDto {
  @IsEnum(PaymentMethod)
  paymentMethod!: PaymentMethod;

  /** Un ajuste de cero no es un ajuste; el signo lo elige quien cierra. */
  @IsInt()
  @Min(Number.MIN_SAFE_INTEGER)
  @Max(Number.MAX_SAFE_INTEGER)
  amountMinor!: number;

  @IsString()
  @Length(3, 200)
  reason!: string;
}

export class ReopenShiftDto {
  /** Identificador de la foto que el dueño eligió corregir. */
  @IsUUID()
  closeId!: string;

  /** Solo para un cierre histórico. Cero requiere una declaración explícita. */
  @ValidateIf((_dto, value) => value !== undefined)
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  verifiedOpeningCashMinor?: number;
}

export class CloseShiftDto {
  @IsOptional()
  @IsUUID()
  cashCountId?: string;

  /** Totales observados al iniciar el conteo, tal como los devuelve el turno. */
  @Matches(/^(0|[1-9]\d{0,18})$/)
  withdrawalsTotalMinor!: string;

  @Matches(/^(0|[1-9]\d{0,18})$/)
  cashSalesMinor!: string;

  /** Versión observada al contar. Cada reapertura o reasignación la incrementa. */
  @IsInt()
  @Min(1)
  @Max(2147483647)
  openingVersion!: number;

  /** Efectivo contado al cerrar, en unidades menores. */
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  countedCashMinor!: number;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ShiftAdjustmentDto)
  adjustments?: ShiftAdjustmentDto[];
}

export class CreateShiftWithdrawalDto {
  @IsInt()
  @Min(1)
  @Max(2147483647)
  openingVersion!: number;

  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  amountMinor!: number;

  @IsOptional()
  @IsUUID()
  withdrawnByUserId?: string;

  @IsOptional()
  @IsString()
  @Length(2, 120)
  withdrawnByName?: string;
}

export class ReassignShiftDto {
  @IsInt()
  @Min(1)
  @Max(2147483647)
  openingVersion!: number;

  @IsUUID()
  responsibleUserId!: string;
}
