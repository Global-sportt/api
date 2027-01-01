import { Body, Controller, HttpCode, Post, Req, Res } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { Public } from '@/common/decorators/public.decorator';
import { requestMetadata } from '@/common/http/request-metadata';
import { randomToken } from '@/common/utils/crypto.util';
import { resolveLoginClient } from './client-identity';
import {
  WhatsAppCodeRequestDto,
  WhatsAppCodeResponseDto,
  WhatsAppCodeVerifyDto,
} from './dto/whatsapp-code.dto';
import { AuthResponseDto } from './dto/auth-response.dto';
import { respondWithSession } from './session-response';
import { AuthCookiesService } from './services/auth-cookies.service';
import { WhatsAppLoginService } from './services/whatsapp-login.service';

/**
 * Acceso con código de un solo uso por WhatsApp (`/auth/whatsapp/code` y
 * `/auth/whatsapp/verify`).
 *
 * Vive en su propio controlador para que `AuthController` conserve el tamaño
 * congelado por la comprobación de arquitectura. Las rutas, los límites por IP
 * y la respuesta de sesión son los mismos que los del resto de `auth`.
 */
@ApiTags('auth', 'Portal web')
@Controller('auth')
export class WhatsAppAuthController {
  constructor(
    private readonly whatsappLogin: WhatsAppLoginService,
    private readonly cookies: AuthCookiesService,
  ) {}

  @Public()
  @Post('whatsapp/code')
  @ApiTags('App móvil')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(202)
  @ApiOperation({
    summary: 'Enviar un código de acceso por WhatsApp',
    description:
      'Recibe solo el celular. Responde 202 con el mismo cuerpo y en el mismo tiempo exista o no una cuenta: si el celular pertenece a una cuenta activa y única, el código de 6 dígitos se guarda y se envía después de la respuesta. Vence a los 15 minutos y se valida en POST /auth/whatsapp/verify.',
  })
  @ApiResponse({ status: 202, type: WhatsAppCodeResponseDto })
  @ApiResponse({ status: 400, description: 'Celular inválido' })
  @ApiResponse({ status: 429, description: 'Demasiadas solicitudes' })
  whatsappCode(
    @Body() dto: WhatsAppCodeRequestDto,
    @Req() req: Request,
  ): Promise<WhatsAppCodeResponseDto> {
    return this.whatsappLogin.requestCode(dto.phone, requestMetadata(req));
  }

  @Public()
  @Post('whatsapp/verify')
  @ApiTags('App móvil')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @ApiOperation({
    summary: 'Validar el código de WhatsApp e iniciar sesión',
    description:
      'Valida el código vigente del celular (15 minutos, un solo uso) y responde la misma sesión que /auth/login: cookies + CSRF para la web y refresh token en el body para la app. Tras demasiados fallos del celular responde 429 solo en este canal: la contraseña sigue disponible.',
  })
  @ApiOkResponse({ type: AuthResponseDto })
  @ApiResponse({ status: 401, description: 'Código inválido, vencido o agotado' })
  @ApiResponse({ status: 403, description: 'Cuenta inactiva o correo sin verificar' })
  @ApiResponse({ status: 429, description: 'Demasiados intentos para el celular o la IP' })
  async whatsappVerify(
    @Body() dto: WhatsAppCodeVerifyDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthResponseDto> {
    const client = resolveLoginClient(req.headers, dto.client);
    const session = await this.whatsappLogin.loginWithCode(
      dto.phone,
      dto.code,
      requestMetadata(req),
      client,
    );
    return respondWithSession({
      req,
      res,
      cookies: this.cookies,
      session,
      client,
      csrfToken: randomToken(32),
    });
  }
}
