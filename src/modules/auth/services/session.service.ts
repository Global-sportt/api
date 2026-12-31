import { Injectable } from '@nestjs/common';
import { AuthEventType, UserStatus, type Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AppConfigService } from '@/config/app-config.service';
import type { RequestMetadata } from '@/common/http/request-metadata';
import { AppError } from '@/common/errors/app-error';
import type { ClientType } from '@/common/types/client';
import {
  randomToken,
  sha256,
} from '@/common/utils/crypto.util';
import { PrismaService } from '@/prisma/prisma.service';
import { REFRESH_TOKEN_PREFIX } from '@/modules/auth/auth.constants';
import { AuthEventsService } from './auth-events.service';
import { TokenService } from './token.service';
import {
  UsersService,
  userWithProfile,
  type PublicUser,
  type UserWithProfile,
} from '@/modules/users/users.service';

const REFRESH_TOKEN_PATTERN =
  /^v1\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([A-Za-z0-9_-]{20,200})$/i;

export interface IssuedSession {
  sessionId: string;
  accessToken: string;
  accessTokenExpiresIn: number;
  accessTokenExpiresAt: string;
  refreshToken: string;
  refreshTokenExpiresAt: Date;
  user: PublicUser;
}

interface SessionRecordInput {
  sessionId: string;
  userId: string;
  meta: RequestMetadata;
  absoluteExpiresAt: Date;
  refreshExpiresAt: Date;
  refreshHash: string;
}

/**
 * Escribe la sesión y su primer refresh token con el cliente recibido, que
 * puede ser transaccional para que la creación de sesión forme parte de una
 * operación mayor (p. ej. consumir un código de acceso).
 */
async function persistSession(
  db: Prisma.TransactionClient,
  input: SessionRecordInput,
): Promise<void> {
  await db.session.create({
    data: {
      id: input.sessionId,
      userId: input.userId,
      expiresAt: input.refreshExpiresAt,
      absoluteExpiresAt: input.absoluteExpiresAt,
      ipHash: input.meta.ipHash,
      userAgent: input.meta.userAgent,
    },
  });
  await db.refreshToken.create({
    data: {
      sessionId: input.sessionId,
      tokenHash: input.refreshHash,
      expiresAt: input.refreshExpiresAt,
    },
  });
}

@Injectable()
export class SessionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly tokens: TokenService,
    private readonly users: UsersService,
    private readonly events: AuthEventsService,
  ) {}

  async createSession(
    user: UserWithProfile,
    meta: RequestMetadata,
    /** Cliente que inicia la sesión; decide la audiencia del access token. */
    client: ClientType = 'web',
    /** Cliente transaccional si la sesión hace parte de una operación mayor. */
    tx?: Prisma.TransactionClient,
  ): Promise<IssuedSession> {
    const sessionId = randomUUID();
    const now = Date.now();
    const absoluteExpiresAt = new Date(
      now + this.config.sessionAbsoluteTtlMs,
    );
    const refreshExpiresAt = new Date(
      Math.min(now + this.config.refreshTokenTtlMs, absoluteExpiresAt.getTime()),
    );
    const initial = this.newRefreshToken(sessionId);

    const input = {
      sessionId,
      userId: user.id,
      meta,
      absoluteExpiresAt,
      refreshExpiresAt,
      refreshHash: initial.hash,
    };
    if (tx) {
      await persistSession(tx, input);
    } else {
      await this.prisma.$transaction((inner) => persistSession(inner, input));
    }

    const access = await this.tokens.signAccessToken({
      userId: user.id,
      sessionId,
      client,
    });

    return {
      sessionId,
      accessToken: access.token,
      accessTokenExpiresIn: access.expiresIn,
      accessTokenExpiresAt: access.expiresAt,
      refreshToken: initial.raw,
      refreshTokenExpiresAt: refreshExpiresAt,
      user: this.users.toPublicUser(user),
    };
  }

  async refresh(
    rawRefreshToken: string,
    meta: RequestMetadata,
    /**
     * Cliente derivado del transporte de la petición (cookie del portal o
     * refresh token en el body de la app), nunca de un campo autodeclarado.
     */
    client: ClientType = 'web',
  ): Promise<IssuedSession> {
    const parsed = this.parseRefreshToken(rawRefreshToken);
    if (!parsed) {
      throw this.invalidRefreshToken();
    }

    const session = await this.prisma.session.findUnique({
      where: { id: parsed.sessionId },
      include: { user: { include: userWithProfile } },
    });

    const now = new Date();
    if (
      !session ||
      session.revokedAt !== null ||
      session.expiresAt <= now ||
      session.absoluteExpiresAt <= now
    ) {
      throw new AppError(
        401,
        'SESSION_EXPIRED',
        'La sesión expiró. Inicia sesión de nuevo.',
      );
    }

    if (session.user.status !== UserStatus.active) {
      await this.revokeSession(session.id, 'user_not_active');
      throw new AppError(
        403,
        'ACCOUNT_SUSPENDED',
        'La cuenta no está activa. Contacta a soporte.',
      );
    }

    const tokenHash = sha256(parsed.secret);
    const token = await this.prisma.refreshToken.findUnique({
      where: { tokenHash },
    });

    if (!token || token.sessionId !== session.id) {
      throw this.invalidRefreshToken();
    }

    if (token.usedAt !== null || token.revokedAt !== null) {
      await this.handleReuse(session.id, session.userId, meta);
      throw this.invalidRefreshToken();
    }

    if (token.expiresAt <= now) {
      await this.revokeSession(session.id, 'refresh_token_expired');
      throw new AppError(
        401,
        'REFRESH_TOKEN_EXPIRED',
        'La sesión expiró. Inicia sesión de nuevo.',
      );
    }

    const nextExpiresAt = new Date(
      Math.min(
        now.getTime() + this.config.refreshTokenTtlMs,
        session.absoluteExpiresAt.getTime(),
      ),
    );
    if (nextExpiresAt <= now) {
      await this.revokeSession(session.id, 'absolute_expiration');
      throw new AppError(
        401,
        'SESSION_EXPIRED',
        'La sesión expiró. Inicia sesión de nuevo.',
      );
    }

    const rotated = await this.rotateRefreshToken(
      session.id,
      token.id,
      nextExpiresAt,
      now,
    );

    if (!rotated) {
      await this.handleReuse(session.id, session.userId, meta);
      throw this.invalidRefreshToken();
    }

    const access = await this.tokens.signAccessToken({
      userId: session.userId,
      sessionId: session.id,
      client,
    });

    await this.events.record({
      type: AuthEventType.refresh_succeeded,
      userId: session.userId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      userAgent: meta.userAgent,
    });

    return {
      sessionId: session.id,
      accessToken: access.token,
      accessTokenExpiresIn: access.expiresIn,
      accessTokenExpiresAt: access.expiresAt,
      refreshToken: rotated.raw,
      refreshTokenExpiresAt: nextExpiresAt,
      user: this.users.toPublicUser(session.user),
    };
  }

  async revokeByRawToken(
    rawRefreshToken: string,
    meta: RequestMetadata,
  ): Promise<boolean> {
    const parsed = this.parseRefreshToken(rawRefreshToken);
    if (!parsed) return false;

    const token = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: sha256(parsed.secret) },
      include: { session: true },
    });
    if (!token || token.sessionId !== parsed.sessionId) return false;

    await this.revokeSession(token.sessionId, 'logout');
    await this.events.record({
      type: AuthEventType.logout,
      userId: token.session.userId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      userAgent: meta.userAgent,
    });
    return true;
  }

  async revokeSession(sessionId: string, reason: string): Promise<void> {
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.session.updateMany({
        where: { id: sessionId, revokedAt: null },
        data: { revokedAt: now, revokedReason: reason },
      }),
      this.prisma.refreshToken.updateMany({
        where: { sessionId, revokedAt: null },
        data: { revokedAt: now },
      }),
    ]);
  }

  async revokeAllForUser(
    userId: string,
    exceptSessionId?: string,
    revokedReason: string = 'logout_all',
  ): Promise<number> {
    const sessions = await this.prisma.session.findMany({
      where: {
        userId,
        revokedAt: null,
        ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}),
      },
      select: { id: true },
    });
    if (sessions.length === 0) return 0;

    const sessionIds = sessions.map((session) => session.id);
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.session.updateMany({
        where: { id: { in: sessionIds } },
        data: { revokedAt: now, revokedReason },
      }),
      this.prisma.refreshToken.updateMany({
        where: { sessionId: { in: sessionIds }, revokedAt: null },
        data: { revokedAt: now },
      }),
    ]);

    return sessionIds.length;
  }

  /**
   * Reclama el refresh token usado y emite el reemplazo en una sola
   * transacción. `null` cuando otra petición ganó la carrera: el llamador lo
   * trata como reuso.
   */
  private async rotateRefreshToken(
    sessionId: string,
    tokenId: string,
    nextExpiresAt: Date,
    now: Date,
  ): Promise<{ raw: string; hash: string } | null> {
    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.refreshToken.updateMany({
        where: {
          id: tokenId,
          usedAt: null,
          revokedAt: null,
        },
        data: { usedAt: now, revokedAt: now },
      });

      if (claimed.count !== 1) return null;

      const replacement = this.newRefreshToken(sessionId);
      const replacementId = randomUUID();

      await tx.refreshToken.create({
        data: {
          id: replacementId,
          sessionId,
          tokenHash: replacement.hash,
          expiresAt: nextExpiresAt,
        },
      });
      await tx.refreshToken.update({
        where: { id: tokenId },
        data: { replacedByTokenId: replacementId },
      });
      await tx.session.update({
        where: { id: sessionId },
        data: { lastUsedAt: now, expiresAt: nextExpiresAt },
      });

      return replacement;
    });
  }

  private async handleReuse(
    sessionId: string,
    userId: string,
    meta: RequestMetadata,
  ): Promise<never> {
    await this.revokeSession(sessionId, 'refresh_token_reuse');
    await this.events.record({
      type: AuthEventType.refresh_reuse_detected,
      userId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      userAgent: meta.userAgent,
      metadata: { sessionId },
    });
    throw new AppError(
      401,
      'REFRESH_TOKEN_REUSED',
      'La sesión se revocó por seguridad. Inicia sesión de nuevo.',
    );
  }

  private newRefreshToken(sessionId: string): {
    raw: string;
    hash: string;
  } {
    const secret = randomToken(32);
    return {
      raw: `${REFRESH_TOKEN_PREFIX}.${sessionId}.${secret}`,
      hash: sha256(secret),
    };
  }

  private parseRefreshToken(
    raw: string,
  ): { sessionId: string; secret: string } | null {
    const match = REFRESH_TOKEN_PATTERN.exec(raw);
    if (!match) return null;
    return { sessionId: match[1], secret: match[2] };
  }

  private invalidRefreshToken(): AppError {
    return new AppError(
      401,
      'REFRESH_TOKEN_INVALID',
      'El refresh token no es válido.',
    );
  }
}
