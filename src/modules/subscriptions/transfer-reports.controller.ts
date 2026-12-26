import { Body, Controller, Get, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsUUID, Matches } from 'class-validator';
import { Authorize } from '@/common/authz/authorize.decorator';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { TenantGuard } from '@/common/guards/tenant.guard';
import type { AuthenticatedPrincipal } from '@/common/types/express';
import { TransferReportsService } from './transfer-reports.service';

class ReportDto {
  @IsUUID()
  periodId!: string;

  @Matches(/^(?![0-9]{13,19}$)[a-zA-Z0-9]{4,48}$/)
  reference!: string;
}
class DecisionDto {
  @IsBoolean()
  approve!: boolean;
}

@ApiTags('subscriptions', 'Portal web')
@ApiBearerAuth()
@Controller('establishments/:establishmentId/subscription')
@UseGuards(TenantGuard, AuthorizationGuard)
export class TransferReportsController {
  constructor(private readonly reports: TransferReportsService) {}

  @Post('transfers')
  @Authorize('establishment', 'update')
  report(
    @Param('establishmentId', ParseUUIDPipe) venue: string,
    @CurrentUser() user: AuthenticatedPrincipal,
    @Body() body: ReportDto,
  ) {
    return this.reports.report(venue, user.userId, body.periodId, body.reference);
  }
}

@ApiTags('plans', 'Portal web')
@ApiBearerAuth()
@Controller('admin/billing/transfers')
@Authorize('plan', 'manage')
@UseGuards(AuthorizationGuard)
export class MasterTransfersController {
  constructor(private readonly reports: TransferReportsService) {}

  @Get()
  pending(@CurrentUser() user: AuthenticatedPrincipal) {
    return this.reports.pending(user.userId);
  }

  @Post(':id/decision')
  decide(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedPrincipal,
    @Body() dto: DecisionDto,
  ) {
    return this.reports.decide(user.userId, id, dto.approve);
  }
}
