import { Controller, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Authorize } from '@/common/authz/authorize.decorator';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import { TenantGuard } from '@/common/guards/tenant.guard';

import { CheckoutValidationService } from './checkout-validation.service';

@ApiTags('subscriptions', 'Portal web')
@ApiBearerAuth()
@Controller('establishments/:establishmentId/subscription')
@UseGuards(TenantGuard, AuthorizationGuard)
export class CheckoutValidationController {
  constructor(private readonly validation: CheckoutValidationService) {}

  @Post('attempts/:chargeId/validate')
  @Authorize('establishment','update')
  async validate(
    @Param('establishmentId',ParseUUIDPipe) establishmentId:string,
    @Param('chargeId',ParseUUIDPipe) id:string,
  ) {
    return this.validation.validate(establishmentId, id);
  }
}
