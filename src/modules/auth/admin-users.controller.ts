import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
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
import { AuthenticatedOnly } from '../../../common/authz/authenticated-only.decorator';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { requestMetadata } from '../../../common/http/request-metadata';
import type { AuthenticatedPrincipal } from '../../../common/types/express';
import { AdminSetPasswordDto } from '../dto/admin-set-password.dto';
import { MessageResponseDto, UserResponseDto } from '../dto/auth-response.dto';
import { AdminUsersService } from '../services/admin-users.service';

@ApiTags('admin')
@ApiBearerAuth()
@Controller('admin/users')
export class AdminUsersController {
  constructor(private readonly adminUsers: AdminUsersService) {}

  @Get()
  @AuthenticatedOnly()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Listar usuarios para que el maestro administre contraseñas',
  })
  @ApiOkResponse({ type: UserResponseDto, isArray: true })
  @ApiResponse({ status: 403, description: 'La cuenta no es maestro' })
  list(@CurrentUser() principal: AuthenticatedPrincipal) {
    return this.adminUsers.list(principal.userId);
  }

  @Post(':userId/password')
  @AuthenticatedOnly()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @ApiOperation({
    summary: 'Cambiar la contraseña de cualquier usuario',
    description:
      'Solo el maestro (platform-admin). Cierra todas las sesiones de esa cuenta.',
  })
  @ApiOkResponse({ type: MessageResponseDto })
  @ApiResponse({ status: 403, description: 'La cuenta no es maestro' })
  @ApiResponse({ status: 404, description: 'Usuario inexistente' })
  @ApiResponse({ status: 422, description: 'Contraseña débil' })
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
}
