import type { AuthEventType, Prisma } from '@prisma/client';
import type { RequestMetadata } from '@/common/http/request-metadata';
import type { RecordAuthEventInput } from './auth-events.service';

export interface LoginEventExtra {
  userId?: string;
  metadata?: Prisma.InputJsonValue;
}

/**
 * Evento de auditoría del login.
 *
 * Los cuatro eventos del flujo (`login_locked`, `login_blocked`,
 * `login_succeeded`) comparten identificador, request y evidencia de red; el
 * constructor evita repetir el mismo objeto en cada rama del método.
 */
export function loginEventInput(
  type: AuthEventType,
  email: string,
  meta: RequestMetadata,
  extra: LoginEventExtra = {},
): RecordAuthEventInput {
  return {
    type,
    userId: extra.userId,
    identifier: email,
    requestId: meta.requestId,
    ipHash: meta.ipHash,
    userAgent: meta.userAgent,
    metadata: extra.metadata,
  };
}
