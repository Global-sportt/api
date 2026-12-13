import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import { PLAN_IDS, type PlanId } from '../plan-catalog';

export class DowngradeDto {
  @ApiProperty({
    enum: PLAN_IDS,
    description:
      'Plan al que se baja en el próximo ciclo. `free` además cancela la renovación.',
  })
  @IsIn(PLAN_IDS)
  planId!: PlanId;
}
