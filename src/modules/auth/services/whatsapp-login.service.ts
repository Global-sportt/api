import { Injectable } from '@nestjs/common';
import { AuthEventType, UserStatus } from '@prisma/client';
import { randomInt } from 'node:crypto';
import { AppError } from '@/common/errors/app-error';
import type { RequestMetadata } from '@/common/http/request-metadata';
import { normalizeColombianMobile } from '@/common/phone/phone-number';
import type { ClientType } from '@/common/types/client';
import { AppConfigService } from '@/config/app-config.service';
import { PrismaService } from '@/prisma/prisma.service';
import { UsersService } from '@/modules/users/users.service';
import { shouldExposeDevAuthTokens } from '@/modules/auth/auth-dev-tokens';
import { AuthEventsService } from './auth-events.service';
import { PasswordService } from './password.service';
import { SessionService, type IssuedSession } from './session.service';
import { WhatsAppService } from './whatsapp.service';

const CODE_DIGITS = 6;
/** Ventana mínima entre dos envíos al mismo celular. */
const RESEND_COOLDOWN_MS = 60_000;

export interface WhatsAppCodeResult {
  message: string;
  dev?: { code: string };
}

/**
 * Acceso con un código de un solo uso enviado por WhatsApp.
 *
 * Son dos pasos: `requestCode` recibe solo el celular y envía el código;
 * `loginWithCode` valida el código vigente (15 minutos por defecto, un solo
 * uso) y abre la sesión como `auth/login`.
 *
 * El envío nunca revela si el celular tiene cuenta: un número desconocido
 * recibe la misma respuesta y no se le manda nada, para no convertir el
 * endpoint en un oráculo ni en un canal de mensajes a terceros.
 */
@Injectable()
export class WhatsAppLoginService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly sessions: SessionService,
    private readonly passwords: PasswordService,
    private readonly events: AuthEventsService,
    private readonly whatsapp: WhatsAppService,
    private readonly config: AppConfigService,
  ) {}

  private get ttlMinutes(): number {
    return Math.max(1, Math.round(this.config.whatsappCodeTtlMs / 60_000));
  }

  async requestCode(
    rawPhone: string,
    meta: RequestMetadata,
  ): Promise<WhatsAppCodeResult> {
    const phone = requireMobilePhone(rawPhone);
    const now = Date.now();
    const active = await this.prisma.phoneLoginCode.findFirst({
      where: { phone, consumedAt: null, expiresAt: { gt: new Date(now) } },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    if (active && now - active.createdAt.getTime() < RESEND_COOLDOWN_MS) {
      // Reenvío inmediato: no se gasta otro mensaje ni se rota el código vivo.
      return { message: this.codeMessage() };
    }

    const user = await this.users.findByPhone(phone);
    if (!user || user.status !== UserStatus.active) {
      return { message: this.codeMessage() };
    }

    const code = randomCode();
    const codeHash = await this.passwords.hash(code);
    const expiresAt = new Date(now + this.config.whatsappCodeTtlMs);
    const created = await this.prisma.$transaction(async (tx) => {
      // Un código nuevo invalida el anterior: solo sirve el último enviado.
      await tx.phoneLoginCode.updateMany({
        where: { phone, consumedAt: null },
        data: { consumedAt: new Date(now) },
      });
      return tx.phoneLoginCode.create({
        data: { phone, codeHash, expiresAt },
        select: { id: true },
      });
    });

    try {
      await this.whatsapp.sendLoginCode(phone, code);
    } catch (error) {
      // Si el mensaje no salió, el código no puede quedar vivo.
      await this.prisma.phoneLoginCode
        .updateMany({
          where: { id: created.id, consumedAt: null },
          data: { consumedAt: new Date() },
        })
        .catch(() => undefined);
      throw error;
    }

    await this.events.record({
      type: AuthEventType.phone_code_requested,
      userId: user.id,
      identifier: phone,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      userAgent: meta.userAgent,
    });

    return {
      message: this.codeMessage(),
      ...(shouldExposeDevAuthTokens(this.config) ? { dev: { code } } : {}),
    };
  }

  async loginWithCode(
    rawPhone: string,
    rawCode: string,
    meta: RequestMetadata,
    client: ClientType = 'web',
  ): Promise<IssuedSession> {
    const phone = requireMobilePhone(rawPhone);
    const now = new Date();
    const record = await this.prisma.phoneLoginCode.findFirst({
      where: { phone, consumedAt: null, expiresAt: { gt: now } },
      orderBy: { createdAt: 'desc' },
    });
    if (
      !record ||
      record.attempts >= this.config.env.WHATSAPP_CODE_MAX_ATTEMPTS
    ) {
      await this.recordFailure(phone, undefined, meta, 'no_active_code');
      throw this.invalidCode();
    }

    const valid = await this.passwords.verify(record.codeHash, rawCode);
    if (!valid) {
      await this.prisma.phoneLoginCode.update({
        where: { id: record.id },
        data: { attempts: { increment: 1 } },
      });
      await this.recordFailure(phone, undefined, meta, 'invalid_code');
      throw this.invalidCode();
    }

    // Un solo uso: si otra petición lo consumió primero, esta falla.
    const consumed = await this.prisma.phoneLoginCode.updateMany({
      where: { id: record.id, consumedAt: null },
      data: { consumedAt: new Date() },
    });
    if (consumed.count !== 1) throw this.invalidCode();

    const user = await this.users.findByPhone(phone);
    if (!user || user.status !== UserStatus.active) {
      await this.recordFailure(phone, user?.id, meta, 'account_not_active');
      throw new AppError(
        403,
        'ACCOUNT_SUSPENDED',
        'La cuenta no está activa. Contacta a soporte.',
      );
    }
    if (user.emailVerifiedAt === null) {
      await this.recordFailure(phone, user.id, meta, 'email_not_verified');
      throw new AppError(
        403,
        'EMAIL_NOT_VERIFIED',
        'Verifica tu correo antes de iniciar sesión.',
      );
    }

    const session = await this.sessions.createSession(user, meta, client);
    await this.users.touchLastLogin(user.id);
    await this.events.record({
      type: AuthEventType.phone_login_succeeded,
      userId: user.id,
      identifier: phone,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      userAgent: meta.userAgent,
    });

    return session;
  }

  private codeMessage(): string {
    return `Si el celular tiene una cuenta activa, enviamos un código por WhatsApp. Vence en ${this.ttlMinutes} minutos.`;
  }

  private async recordFailure(
    phone: string,
    userId: string | undefined,
    meta: RequestMetadata,
    reason: string,
  ): Promise<void> {
    await this.events.record({
      type: AuthEventType.phone_login_failed,
      userId,
      identifier: phone,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      userAgent: meta.userAgent,
      metadata: { reason },
    });
  }

  private invalidCode(): AppError {
    return new AppError(
      401,
      'WHATSAPP_CODE_INVALID',
      'El código no es válido o expiró. Solicita uno nuevo.',
    );
  }
}

function requireMobilePhone(raw: string): string {
  const phone = normalizeColombianMobile(raw);
  if (!phone) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'phone debe ser un celular colombiano de 10 dígitos (por ejemplo 3001234567).',
      [{ field: 'phone', constraints: ['matches'] }],
    );
  }
  return phone;
}

function randomCode(): string {
  let code = '';
  for (let index = 0; index < CODE_DIGITS; index += 1) {
    code += randomInt(0, 10).toString();
  }
  return code;
}
