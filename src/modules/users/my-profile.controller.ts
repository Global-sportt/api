import {
  Body,
  Controller,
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
import { AuthenticatedOnly } from '@/common/authz/authenticated-only.decorator';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import type { AuthenticatedPrincipal } from '@/common/types/express';
import { UpdateMyProfileDto } from './dto/update-my-profile.dto';
import { MyProfileService } from './my-profile.service';

@ApiTags('users', 'Portal web')
@ApiBearerAuth()
@Controller('me/profile')
@UseGuards(AuthorizationGuard)
export class MyProfileController {
  constructor(private readonly profiles: MyProfileService) {}

  @Patch()
  @AuthenticatedOnly()
  @ApiOperation({
    summary: 'Actualizar la fecha de nacimiento y la foto del cliente',
    description:
      'Sólo el propio usuario. `avatarUrl` debe pertenecer al dominio de imágenes configurado; se obtiene subiendo el archivo con `POST /me/uploads/avatar`. `null` elimina la foto. El body vacío responde 400.',
  })
  @ApiOkResponse({ description: 'Perfil actualizado' })
  @ApiResponse({
    status: 400,
    description:
      'Datos inválidos, body vacío o avatarUrl fuera del dominio configurado.',
  })
  update(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Body() dto: UpdateMyProfileDto,
  ) {
    return this.profiles.update(user.userId, dto);
  }
}
