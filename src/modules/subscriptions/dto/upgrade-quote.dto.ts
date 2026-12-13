import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import { PAID_PLAN_IDS, type PaidPlanId } from '../plan-catalog';

export class UpgradeQuoteDto {
  @ApiProperty({
    enum: PAID_PLAN_IDS,
    description: 'Plan de pago al que se quiere promover la sede.',
  })
  @IsIn(PAID_PLAN_IDS)
  planId!: PaidPlanId;
}
