import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'node:crypto';
import { JsonWebTokenError, TokenExpiredError } from 'jsonwebtoken';
import { AppConfigService } from '@/config/app-config.service';
import { AppError } from '@/common/errors/app-error';
import type { AuthenticatedPrincipal } from '@/common/types/express';
import { isClientType, type ClientType } from '@/common/types/client';

interface AccessTokenPayload {
  sub?: string;
  sid?: string;
  typ?: string;
  jti?: string;
  /** Cliente al que se emitió el token; se contrasta con la audiencia. */
  cli?: string;
  aud?: string | string[];
}

export interface SignedAccessToken {
  token: string;
  expiresIn: number;
  expiresAt: string;
}

@Injectable()
export class TokenService {
  constructor(
    private readonly jwt: JwtService,
    private readonly config: AppConfigService,
  ) {}

  /**
   * Firma el access token con la audiencia del cliente que lo pidió: portal y
   * app móvil no comparten audiencia, así que un token no sirve para el otro
   * y la identidad del cliente se puede verificar sin cabeceras de navegador.
   */
  async signAccessToken(input: {
    userId: string;
    sessionId: string;
    client?: ClientType;
  }): Promise<SignedAccessToken> {
    const client = input.client ?? 'web';
    const expiresIn = this.config.accessTokenTtlSeconds;
    const token = await this.jwt.signAsync(
      {
        sub: input.userId,
        sid: input.sessionId,
        typ: 'access',
        cli: client,
      },
      {
        expiresIn,
        jwtid: randomUUID(),
        audience: this.config.jwtAudienceFor(client),
      },
    );

    return {
      token,
      expiresIn,
      expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
    };
  }

  async verifyAccessToken(token: string): Promise<AuthenticatedPrincipal> {
    let payload: AccessTokenPayload;

    try {
      payload = await this.jwt.verifyAsync<AccessTokenPayload>(token, {
        algorithms: ['HS256'],
        audience: this.config.jwtAudiences,
      });
    } catch (error) {
      if (error instanceof TokenExpiredError) {
        throw new AppError(401, 'TOKEN_EXPIRED', 'El token de acceso expiró.');
      }
      if (error instanceof JsonWebTokenError) {
        throw new AppError(401, 'INVALID_TOKEN', 'El token de acceso no es válido.');
      }
      throw new AppError(401, 'INVALID_TOKEN', 'El token de acceso no es válido.');
    }

    if (
      payload.typ !== 'access' ||
      typeof payload.sub !== 'string' ||
      typeof payload.sid !== 'string'
    ) {
      throw new AppError(401, 'INVALID_TOKEN', 'El token de acceso no es válido.');
    }

    const client = this.clientFromPayload(payload);
    if (!client) {
      throw new AppError(401, 'INVALID_TOKEN', 'El token de acceso no es válido.');
    }

    return {
      userId: payload.sub,
      sessionId: payload.sid,
      client,
    };
  }

  /**
   * La audiencia firmada es la que manda. Si el token trae `cli`, debe
   * coincidir con la audiencia y ésta ser única; los tokens emitidos antes de
   * separar audiencias solo llevan la del portal y siguen siendo válidos.
   */
  private clientFromPayload(payload: AccessTokenPayload): ClientType | null {
    const audiences = Array.isArray(payload.aud)
      ? payload.aud
      : payload.aud
        ? [payload.aud]
        : [];

    if (payload.cli === undefined) {
      return audiences.length === 1 &&
        audiences[0] === this.config.jwtAudience
        ? 'web'
        : null;
    }

    if (!isClientType(payload.cli)) return null;
    if (audiences.length !== 1) return null;
    return audiences[0] === this.config.jwtAudienceFor(payload.cli)
      ? payload.cli
      : null;
  }
}
