import { Injectable } from '@nestjs/common';
import { AuthEventType, UserStatus, type PhoneLoginCode } from '@prisma/client';
import { randomInt } from 'node:crypto';
import { AppError } from '@/common/errors/app-error';
import type { RequestMetadata } from '@/common/http/request-metadata';
import { AppLogger } from '@/common/logging/app-logger.service';
import { normalizeColombianMobile } from '@/common/phone/phone-number';
import { maskPhoneSuffix } from '@/common/privacy/mask-phone';
import type { ClientType } from '@/common/types/client';
import { hashIdentifier } from '@/common/utils/crypto.util';
import { AppConfigService } from '@/config/app-config.service';
import { PrismaService } from '@/prisma/prisma.service';
import {
  UsersService,
  type UserWithProfile,
} from '@/modules/users/users.service';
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
 * `requestCode` responde siempre igual —estado, cuerpo y tiempo— exista o no
 * una cuenta con ese celular: la búsqueda, el hash, el registro y el envío
 * corren después de responder, y solo con una cuenta activa y única. Un número
 * desconocido no deja fila ni recibe mensaje, y tampoco puede distinguirse por
 * la respuesta.
 *
 * El código queda ligado a la cuenta resuelta al pedirlo. El canal de WhatsApp
 * tiene topes por celular (códigos emitidos y verificaciones fallidas) que no
 * afectan el acceso con contraseña.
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
    private readonly logger: AppLogger,
  ) {}

  /**
   * Pide un código para el celular. La respuesta es inmediata y genérica; la
   * búsqueda de la cuenta, el hash, el registro y el envío siguen en segundo
   * plano para no delatar con el tiempo ni con el estado si hay cuenta.
   */
  async requestCode(
    rawPhone: string,
    meta: RequestMetadata,
  ): Promise<WhatsAppCodeResult> {
    const phone = requireMobilePhone(rawPhone);
    const code = randomCode();
    void this.issueCode(phone, code, meta);
    return {
      message: this.codeMessage(),
      ...(shouldExposeDevAuthTokens(this.config) ? { dev: { code } } : {}),
    };
  }

  /**
   * Emite y envía el código en segundo plano.
   *
   * Un bloqueo por celular (`pg_advisory_xact_lock`) serializa las solicitudes
   * simultáneas: dentro del bloqueo se repite la ventana de reenvío, se cuenta
   * el tope de códigos por celular y se invalidan los anteriores, así que nunca
   * quedan dos códigos vigentes ni se duplican mensajes.
   */
  private async issueCode(
    phone: string,
    code: string,
    meta: RequestMetadata,
  ): Promise<void> {
    try {
      const user = await this.users.findByPhone(phone);
      if (!user || user.status !== UserStatus.active) return;

      const now = Date.now();
      const created = await this.createCode(
        phone,
        user.id,
        await this.passwords.hash(code),
        now,
      );
      if (!created) return;
      await this.deliverCode(phone, code, created.id, user.id, meta);
    } catch (error) {
      this.logger.raw.error(
        {
          event: 'whatsapp_login_issue_failed',
          to: maskPhoneSuffix(phone),
          err: error,
        },
        'whatsapp_login_issue_failed',
      );
    }
  }

  /**
   * Crea el código dentro de un bloqueo por celular: repite la ventana de
   * reenvío, aplica el tope de códigos por celular e invalida los anteriores,
   * así que nunca quedan dos códigos vigentes ni se duplican mensajes.
   * Devuelve `null` cuando no corresponde emitir.
   */
  private createCode(
    phone: string,
    userId: string,
    codeHash: string,
    now: number,
  ): Promise<{ id: string } | null> {
    const expiresAt = new Date(now + this.config.whatsappCodeTtlMs);
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${phone}))`;
      const active = await tx.phoneLoginCode.findFirst({
        where: { phone, consumedAt: null, expiresAt: { gt: new Date(now) } },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      });
      if (active && now - active.createdAt.getTime() < RESEND_COOLDOWN_MS) {
        // Reenvío inmediato: no se gasta otro mensaje ni se rota el vivo.
        return null;
      }
      const issued = await tx.phoneLoginCode.count({
        where: {
          phone,
          createdAt: {
            gt: new Date(
              now - this.config.env.WHATSAPP_PHONE_CODE_WINDOW_MINUTES * 60_000,
            ),
          },
        },
      });
      if (issued >= this.config.env.WHATSAPP_PHONE_CODE_MAX) return null;
      // Un código nuevo invalida el anterior: solo sirve el último enviado.
      await tx.phoneLoginCode.updateMany({
        where: { phone, consumedAt: null },
        data: { consumedAt: new Date(now) },
      });
      return tx.phoneLoginCode.create({
        data: { phone, userId, codeHash, expiresAt },
        select: { id: true },
      });
    });
  }

  /** Envía el código; si el mensaje no sale, invalida la fila emitida. */
  private async deliverCode(
    phone: string,
    code: string,
    codeId: string,
    userId: string,
    meta: RequestMetadata,
  ): Promise<void> {
    try {
      await this.whatsapp.sendLoginCode(phone, code);
    } catch (error) {
      await this.prisma.phoneLoginCode
        .updateMany({
          where: { id: codeId, consumedAt: null },
          data: { consumedAt: new Date() },
        })
        .catch(() => undefined);
      this.logger.raw.error(
        {
          event: 'whatsapp_login_delivery_failed',
          to: maskPhoneSuffix(phone),
          err: error,
        },
        'whatsapp_login_delivery_failed',
      );
      return;
    }

    await this.events.record({
      type: AuthEventType.phone_code_requested,
      userId,
      identifier: phone,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      userAgent: meta.userAgent,
    });
  }

  async loginWithCode(
    rawPhone: string,
    rawCode: string,
    meta: RequestMetadata,
    client: ClientType = 'web',
  ): Promise<IssuedSession> {
    const phone = requireMobilePhone(rawPhone);
    const now = new Date();
    await this.assertPhoneNotBlocked(phone);
    const record = await this.activeCode(phone, now, meta);
    await this.reserveAttempt(record, now, phone, meta);
    const valid = await this.passwords.verify(record.codeHash, rawCode);
    if (!valid) {
      await this.recordFailure(
        phone,
        record.userId ?? undefined,
        meta,
        'invalid_code',
      );
      throw this.invalidCode();
    }
    // La cuenta se valida antes de abrir la transacción: un rechazo no
    // revierte el evento `phone_login_failed`.
    const user = await this.accountFor(record, phone, meta);
    const session = await this.openSession(user, record, meta, client);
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

  /**
   * Tope de fallos por celular en la ventana: cuenta los eventos
   * `phone_login_failed` de todos los códigos del número, no solo del vigente.
   */
  private async assertPhoneNotBlocked(phone: string): Promise<void> {
    const windowMs =
      this.config.env.WHATSAPP_PHONE_FAILURE_WINDOW_MINUTES * 60_000;
    const failures = await this.prisma.authEvent.count({
      where: {
        identifierHash: hashIdentifier(phone, this.config.env.PII_HASH_SECRET),
        type: AuthEventType.phone_login_failed,
        createdAt: { gte: new Date(Date.now() - windowMs) },
      },
    });
    if (failures >= this.config.env.WHATSAPP_PHONE_FAILURE_MAX) {
      throw new AppError(
        429,
        'WHATSAPP_PHONE_BLOCKED',
        'Demasiados intentos fallidos para este celular. Espera unos minutos o ingresa con tu contraseña.',
      );
    }
  }

  private async activeCode(
    phone: string,
    now: Date,
    meta: RequestMetadata,
  ): Promise<PhoneLoginCode> {
    const record = await this.prisma.phoneLoginCode.findFirst({
      where: { phone, consumedAt: null, expiresAt: { gt: now } },
      orderBy: { createdAt: 'desc' },
    });
    if (!record) {
      await this.recordFailure(phone, undefined, meta, 'no_active_code');
      throw this.invalidCode();
    }
    return record;
  }

  /**
   * Reserva el intento antes de comparar: el tope y el incremento son una sola
   * escritura condicional, así que dos peticiones no gastan el mismo intento.
   * El quinto intento todavía se admite si es correcto.
   */
  private async reserveAttempt(
    record: PhoneLoginCode,
    now: Date,
    phone: string,
    meta: RequestMetadata,
  ): Promise<void> {
    const reserved = await this.prisma.phoneLoginCode.updateMany({
      where: {
        id: record.id,
        consumedAt: null,
        expiresAt: { gt: now },
        attempts: { lt: this.config.env.WHATSAPP_CODE_MAX_ATTEMPTS },
      },
      data: { attempts: { increment: 1 } },
    });
    if (reserved.count !== 1) {
      await this.recordFailure(
        phone,
        record.userId ?? undefined,
        meta,
        'attempts_exhausted',
      );
      throw this.invalidCode();
    }
  }

  /** La cuenta es la que se resolvió al emitir el código. */
  private async accountFor(
    record: PhoneLoginCode,
    phone: string,
    meta: RequestMetadata,
  ): Promise<UserWithProfile> {
    const user = record.userId
      ? await this.users.findById(record.userId)
      : null;
    if (!user) {
      await this.recordFailure(
        phone,
        record.userId ?? undefined,
        meta,
        'account_missing',
      );
      throw this.invalidCode();
    }
    // El código solo sirve mientras el perfil conserve el mismo celular
    // canónico: si administración lo cambia o lo borra, deja de valer.
    if (normalizeColombianMobile(user.profile?.phone) !== phone) {
      await this.recordFailure(phone, user.id, meta, 'phone_changed');
      throw this.invalidCode();
    }
    if (user.status !== UserStatus.active) {
      await this.recordFailure(phone, user.id, meta, 'account_not_active');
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
    return user;
  }

  /**
   * Consume el código y abre la sesión en una sola transacción: el consumo
   * condicional (`consumedAt: null`), la sesión, su refresh token y el último
   * acceso se confirman juntos. Si la sesión no se puede escribir, el código
   * sigue vigente y puede reintentarse; nunca queda un código gastado sin
   * credenciales ni una sesión creada que no se entregó.
   */
  private async openSession(
    user: UserWithProfile,
    record: PhoneLoginCode,
    meta: RequestMetadata,
    client: ClientType,
  ): Promise<IssuedSession> {
    let alreadyConsumed = false;
    try {
      return await this.prisma.$transaction(async (tx) => {
        const consumed = await tx.phoneLoginCode.updateMany({
          where: { id: record.id, consumedAt: null },
          data: { consumedAt: new Date() },
        });
        if (consumed.count !== 1) {
          alreadyConsumed = true;
          throw this.invalidCode();
        }
        const session = await this.sessions.createSession(
          user,
          meta,
          client,
          tx,
        );
        await this.users.touchLastLogin(user.id, tx);
        return session;
      });
    } catch (error) {
      // Si la sesión no se llegó a abrir se devuelve el intento reservado,
      // también en el quinto intento; si el código ya lo consumió otra
      // petición, el intento cuenta como fallo.
      if (!alreadyConsumed) await this.releaseAttempt(record.id);
      throw error;
    }
  }

  /** Devuelve la reserva de intento cuando no se pudo abrir la sesión. */
  private async releaseAttempt(codeId: string): Promise<void> {
    await this.prisma.phoneLoginCode
      .updateMany({
        where: { id: codeId, consumedAt: null, attempts: { gt: 0 } },
        data: { attempts: { decrement: 1 } },
      })
      .catch(() => undefined);
  }

  private codeMessage(): string {
    const ttlMinutes = Math.max(
      1,
      Math.round(this.config.whatsappCodeTtlMs / 60_000),
    );
    return `Si el celular tiene una cuenta activa, enviamos un código por WhatsApp. Vence en ${ttlMinutes} minutos.`;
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
