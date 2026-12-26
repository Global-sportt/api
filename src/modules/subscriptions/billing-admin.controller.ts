import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsUUID, Matches, ValidateIf } from 'class-validator';
import { Authorize } from '@/common/authz/authorize.decorator';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import type { AuthenticatedPrincipal } from '@/common/types/express';
import { SubscriptionReconciliationService } from './subscription-reconciliation.service';
import { BillingAdminService } from './billing-admin.service';

class ProviderRefDto {
  @Matches(/^[a-zA-Z0-9_-]{1,80}$/)
  providerRef!:string;
}

class ChargeReviewDto {
  @IsIn(['duplicate', 'refund'])
  category!: 'duplicate' | 'refund';
}

class FeeDto {
  @Matches(/^(0|[1-9][0-9]{0,17})$/)
  amount!:string;
  @ValidateIf((_object,value)=>value!==null)
  @Matches(/^(0|[1-9][0-9]{0,17})$/)
  previous!:string|null;
}

class CursorDto {
  @IsOptional()
  @IsUUID()
  after?: string;
}
class IncidentDto {
  @IsIn(['transfer', 'duplicate', 'refund', 'discount', 'other'])
  category!: string;
}

@ApiTags('plans', 'Portal web')
@ApiBearerAuth()
@Controller('admin/billing')
@Authorize('plan', 'manage')
@UseGuards(AuthorizationGuard)
export class BillingAdminController {
  constructor(private readonly billing: BillingAdminService,
    private readonly reconciliation:SubscriptionReconciliationService) {}

  @Post('attempts/:id/check')
  check(@Param('id',ParseUUIDPipe) id:string,@CurrentUser() actor:AuthenticatedPrincipal,@Body() dto:ProviderRefDto){
    return this.reconciliation.checkMissing(id,actor.userId,dto.providerRef);
  }

  @Get()
  list(@Query() query: CursorDto) {
    return this.billing.list(query.after);
  }

  @Post('attempts/:id/reviews')
  reportCharge(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedPrincipal,
    @Body() dto: ChargeReviewDto,
  ) {
    return this.billing.reportCharge(id, actor.userId, dto.category);
  }

  @Post('attempts/:id/fee')
  recordFee(@Param('id',ParseUUIDPipe) id:string,@CurrentUser() actor:AuthenticatedPrincipal,@Body() dto:FeeDto) {
    return this.billing.recordFee(id,actor.userId,dto.amount,dto.previous);
  }

  @Get('metrics')
  metrics() {
    return this.billing.metrics();
  }

  @Get(':id/attempts')
  attempts(@Param('id', ParseUUIDPipe) id: string, @Query() query: CursorDto) {
    return this.billing.attempts(id, query.after);
  }

  @Post(':id/incidents')
  incident(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedPrincipal,
    @Body() dto: IncidentDto,
  ) {
    return this.billing.incident(id, actor.userId, dto.category);
  }
}
