import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { Authorize } from '@/common/authz/authorize.decorator';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { requestMetadata } from '@/common/http/request-metadata';
import type { AuthenticatedPrincipal } from '@/common/types/express';
import { AdminSetPasswordDto } from '@/modules/auth/dto/admin-set-password.dto';
import { AdminDirectoryUserDto } from '@/modules/auth/dto/admin-directory-user.dto';
import { MessageResponseDto } from '@/modules/auth/dto/auth-response.dto';
import { AdminUsersService } from '@/modules/auth/services/admin-users.service';
import {
  UpdateUserStatusDto,
  UserStatusResponseDto,
} from './dto/update-user-status.dto';
import { UserStatusService } from './user-status.service';

@ApiTags('users', 'admin', 'Portal web')
@ApiBearerAuth()
@Controller('admin/users')
@UseGuards(AuthorizationGuard)
export class AdminUsersController {
  constructor(
    private readonly adminUsers: AdminUsersService,
    private readonly userStatus: UserStatusService,
  ) {}

  @Get()
  @Authorize('user', 'read')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Listar usuarios (plataforma)',
    description:
      'Directorio de cuentas para operaciones de plataforma. Requiere `user:read` en alcance platform.',
  })
  @ApiOkResponse({ type: AdminDirectoryUserDto, isArray: true })
  @ApiResponse({ status: 403, description: 'Sin permiso user:read.' })
  async list(): Promise<AdminDirectoryUserDto[]> {
    const users = await this.adminUsers.list();
    return users.map((user) => AdminDirectoryUserDto.from(user));
  }

  @Post(':userId/password')
  @Authorize('user', 'reset-password')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @ApiOperation({
    summary: 'Restablecer la contraseña de una cuenta (plataforma)',
    description:
      'Requiere `user:reset-password` en alcance platform. Cierra todas las sesiones de la cuenta afectada.',
  })
  @ApiOkResponse({ type: MessageResponseDto })
  @ApiResponse({ status: 403, description: 'Sin permiso user:reset-password.' })
  @ApiResponse({ status: 404, description: 'Usuario inexistente.' })
  @ApiResponse({ status: 422, description: 'Contraseña débil.' })
  setPassword(
    @CurrentUser() principal: AuthenticatedPrincipal,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: AdminSetPasswordDto,
    @Req() req: Request,
  ) {
    return this.adminUsers.setPassword(
      principal.userId,
      userId,
      dto.password,
      requestMetadata(req),
    );
  }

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