import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import {
  PAID_PLAN_IDS,
  PERIODICITIES,
  type PaidPlanId,
  type Periodicity,
} from '../plan-catalog';

export class StartSubscriptionDto {
  @ApiProperty({
    enum: PAID_PLAN_IDS,
    description: 'Plan de pago que se contrata. El plan Free no se contrata.',
  })
  @IsIn(PAID_PLAN_IDS)
  planId!: PaidPlanId;

  @ApiProperty({
    enum: PERIODICITIES,
    description: 'Periodicidad de cobro y de renovación.',
  })
  @IsIn(PERIODICITIES)
  periodicity!: Periodicity;
}
