import { Body, Controller, Get, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsBoolean, IsIn, IsInt, IsISO8601, Matches, Min, Max } from 'class-validator';
import { Authorize } from '@/common/authz/authorize.decorator';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { TenantGuard } from '@/common/guards/tenant.guard';
import type { AuthenticatedPrincipal } from '@/common/types/express';
import { BillingCampaignsService } from './billing-campaigns.service';

class RedeemDto {
  @Matches(/^[A-Za-z0-9_-]{4,32}$/)
  code!: string;
}
class CampaignDto extends RedeemDto {
  @IsIn(['basic', 'premium'])
  planId!: string;
  @IsInt()
  @Min(1)
  @Max(99)
  percent!: number;
  @IsInt()
  @Min(1)
  @Max(1000000)
  maxUses!: number;
  @IsInt()
  @Min(0)
  @Max(1200)
  minimumPaid!: number;
  @IsBoolean()
  recoveredOnly!: boolean;
  @IsOptional() @IsIn(['monthly','quarterly','yearly'])
  periodicity?:'monthly'|'quarterly'|'yearly';
  @IsOptional() @IsBoolean()
  showOnRecovery?: boolean;
  @IsISO8601({ strict: true })
  startsAt!: string;
  @IsISO8601({ strict: true })
  endsAt!: string;
}

@ApiTags('subscriptions', 'Portal web')
@ApiBearerAuth()
@Controller('establishments/:establishmentId/subscription')
@UseGuards(TenantGuard, AuthorizationGuard)
export class RedeemController {
  constructor(private readonly campaigns: BillingCampaignsService) {}

  @Get('recovery-offers')
  @Authorize('establishment','update')
  offers(@Param('establishmentId',ParseUUIDPipe) venue:string){
    return this.campaigns.offers(venue);
  }

  @Post('coupon')
  @Authorize('establishment', 'update')
  redeem(
    @Param('establishmentId', ParseUUIDPipe) venue: string,
    @CurrentUser() user: AuthenticatedPrincipal,
    @Body() body: RedeemDto,
  ) {
    return this.campaigns.redeem(venue, user.userId, body.code);
  }
}

@ApiTags('plans', 'Portal web')
@ApiBearerAuth()
@Controller('admin/billing/campaigns')
@Authorize('plan', 'manage')
@UseGuards(AuthorizationGuard)
export class BillingCampaignsController {
  constructor(private readonly campaigns: BillingCampaignsService) {}
  @Get()
  list(@CurrentUser() user: AuthenticatedPrincipal) {
    return this.campaigns.list(user.userId);
  }
  @Post()
  create(@CurrentUser() user: AuthenticatedPrincipal, @Body() body: CampaignDto) {
    return this.campaigns.create(user.userId, body);
  }
}
