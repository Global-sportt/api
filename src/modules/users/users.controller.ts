import {
  Body,
  Controller,
  Param,
  Patch,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Authorize } from '../../common/authz/authorize.decorator';
import { AuthorizationGuard } from '../../common/authz/authorization.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { AuthenticatedPrincipal } from '../../common/types/express';
import {
  UpdateUserStatusDto,
  UserStatusResponseDto,
} from './dto/update-user-status.dto';
import { UserStatusService } from './user-status.service';

@ApiTags('users')
@ApiBearerAuth()
@Controller('admin/users')
@UseGuards(AuthorizationGuard)
export class AdminUsersController {
  constructor(private readonly userStatus: UserStatusService) {}

  @Patch(':userId/status')
  @Authorize('user', 'block')
  @ApiOperation({
    summary: 'Bloquear o reactivar una cuenta (plataforma)',
    description:
      'Solo platform-admin. Transiciones permitidas: active -> suspended y suspended -> active. Repetir el estado actual responde 200 sin escribir; cualquier otra transición responde 409 INVALID_STATE. Suspender revoca las sesiones y refresh tokens del usuario en la misma transacción, por lo que el login y el refresh pasan a responder 403 ACCOUNT_SUSPENDED. Un administrador no puede cambiar el estado de su propia cuenta.',
  })
  @ApiOkResponse({
    type: UserStatusResponseDto,
    description: 'Usuario con su estado actualizado',
  })
  @ApiResponse({ status: 400, description: 'status inválido o ausente.' })
  @ApiResponse({ status: 403, description: 'Sin permiso user:block.' })
  @ApiResponse({ status: 404, description: 'Usuario no encontrado.' })
  @ApiResponse({
    status: 409,
    description: 'Transición de estado no permitida o cambio de la propia cuenta.',
  })
  changeStatus(
    @Param('userId') userId: string,
    @CurrentUser() user: AuthenticatedPrincipal,
    @Body() dto: UpdateUserStatusDto,
  ) {
    return this.userStatus.changePlatformStatus(
      user.userId,
      userId,
      dto.status,
    );
  }
}
