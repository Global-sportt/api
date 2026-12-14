import {
  Body,
  Controller,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { AuthenticatedOnly } from '@/common/authz/authenticated-only.decorator';
import { Authorize } from '@/common/authz/authorize.decorator';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { TenantGuard } from '@/common/guards/tenant.guard';
import type { AuthenticatedPrincipal } from '@/common/types/express';
import {
  PresignAvatarUploadDto,
  PresignImageUploadDto,
} from './dto/presign-upload.dto';
import { UploadsService } from './uploads.service';

@ApiTags('uploads', 'Portal web')
@ApiBearerAuth()
@Controller('establishments/:establishmentId/uploads')
@UseGuards(TenantGuard, AuthorizationGuard)
export class TenantUploadsController {
  constructor(private readonly uploads: UploadsService) {}

  @Post('images')
  @Authorize('establishment', 'update')
  @HttpCode(201)
  @ApiOperation({
    summary: 'Firmar la carga de una imagen de la sede o de una cancha',
    description:
      'Devuelve una URL PUT de vida corta (≤ 900 s) acotada a la sede. Solo el dueño de la sede o un administrador de plataforma puede pedirla. Nunca devuelve las llaves del almacenamiento. Con `kind = space` hay que enviar `spaceId` de esa misma sede.',
  })
  @ApiCreatedResponse({ description: 'URL firmada de carga' })
  @ApiResponse({ status: 400, description: 'Tipo o tamaño no permitido.' })
  @ApiResponse({
    status: 403,
    description: 'Sin establishment:update o no es dueño de la sede.',
  })
  @ApiResponse({ status: 404, description: 'Establecimiento o cancha inexistente.' })
  @ApiResponse({
    status: 503,
    description: 'El almacenamiento de imágenes no está configurado.',
  })
  presignImage(
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @CurrentUser() user: AuthenticatedPrincipal,
    @Body() dto: PresignImageUploadDto,
  ) {
    return this.uploads.presignEstablishmentImage(
      user.userId,
      establishmentId,
      dto,
    );
  }
}

@ApiTags('uploads', 'Portal web')
@ApiBearerAuth()
@Controller('me/uploads')
@UseGuards(AuthorizationGuard)
export class MyUploadsController {
  constructor(private readonly uploads: UploadsService) {}

  @Post('avatar')
  @AuthenticatedOnly()
  @HttpCode(201)
  @ApiOperation({
    summary: 'Firmar la carga de la foto de perfil',
    description:
      'Cualquier usuario autenticado puede subir su propia foto. La key queda dentro de `users/<userId>/avatar/`; el cliente sólo envía el tipo y el tamaño.',
  })
  @ApiCreatedResponse({ description: 'URL firmada de carga' })
  @ApiResponse({ status: 400, description: 'Tipo o tamaño no permitido.' })
  @ApiResponse({
    status: 503,
    description: 'El almacenamiento de imágenes no está configurado.',
  })
  presignAvatar(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Body() dto: PresignAvatarUploadDto,
  ) {
    return this.uploads.presignAvatar(user.userId, dto);
  }
}
