import {
  Inject,
  Injectable,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import {
  NotificationPushKind,
  NotificationPushStatus,
  Prisma,
} from '@prisma/client';
import { AppLogger } from '@/common/logging/app-logger.service';
import { PrismaService } from '@/prisma/prisma.service';
import { isUniqueViolation } from './booking-errors';

/**
 * Outbox de push persistente.
 *
 * La fila se escribe en la misma transacción que el hecho que la origina
 * (aviso de reserva, recordatorio o cierre) **antes** de intentar la entrega:
 * un fallo del transporte o la ausencia de dispositivo nunca pierde el
 * contenido. `dedupeKey` identifica el hecho y hace idempotente el reenvío.
 */
export const PUSH_TRANSPORT = 'PUSH_TRANSPORT';

/** Cada cuánto el outbox reintenta las filas pendientes vencidas. */
export const OUTBOX_DISPATCH_INTERVAL_MS = 60_000;

/** Intentos antes de marcar el push como `failed`. */
export const MAX_PUSH_ATTEMPTS = 5;

const RETRY_BASE_MS = 60_000;
const RETRY_MAX_MS = 30 * 60_000;
const DEFAULT_DISPATCH_LIMIT = 50;

export interface PushMessage {
  title: string;
  body: string;
  /** Contenido exacto que recibe el conector móvil. */
  data: Record<string, unknown>;
}

export interface PushDeviceTarget {
  token: string;
  platform: string;
}

/** Conector móvil. La implementación por defecto no contacta servicios reales. */
export interface PushTransport {
  deliver(
    message: PushMessage,
    devices: readonly PushDeviceTarget[],
  ): Promise<void>;
}

export interface EnqueueNotificationPushInput {
  establishmentId: string;
  kind: NotificationPushKind;
  /** Identifica el hecho: aviso + destinatario, recordatorio o cierre. */
  dedupeKey: string;
  recipientUserId: string;
  message: PushMessage;
}

export interface DispatchSummary {
  sent: number;
  skippedNoDevice: number;
  retried: number;
  failed: number;
}

/** Subconjunto de Prisma válido tanto para el cliente como para una `tx`. */
export type OutboxClient = Pick<
  Prisma.TransactionClient,
  'notificationDevice' | 'notificationPush'
>;

/**
 * Transporte por defecto: registra la entrega y no contacta servicios reales.
 * El conector móvil se inyecta con `PUSH_TRANSPORT` cuando exista.
 */
export class LoggingPushTransport implements PushTransport {
  constructor(private readonly logger: Pick<AppLogger, 'raw'>) {}

  async deliver(
    message: PushMessage,
    devices: readonly PushDeviceTarget[],
  ): Promise<void> {
    this.logger.raw.info(
      {
        event: 'push.delivered',
        pushEvent: message.data.event ?? null,
        devices: devices.length,
        platforms: [...new Set(devices.map((device) => device.platform))].sort(
          compareCodeUnits,
        ),
      },
      'push.delivered',
    );
  }
}

@Injectable()
export class NotificationOutboxService implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly logger: AppLogger,
    @Inject(PUSH_TRANSPORT) private readonly transport: PushTransport,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => {
      void this.dispatchPending().catch((error: unknown) => {
        this.logger.error(error, 'NotificationOutboxService');
      });
    }, OUTBOX_DISPATCH_INTERVAL_MS);

    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /**
   * Encola el push del hecho. Sin dispositivos activos la fila se guarda como
   * `skipped_no_device`: el aviso persistente sigue en la bandeja y el push
   * queda disponible cuando el usuario registre un dispositivo.
   */
  async enqueue(
    client: OutboxClient,
    input: EnqueueNotificationPushInput,
  ): Promise<NotificationPushStatus> {
    const devices = await client.notificationDevice.count({
      where: { userId: input.recipientUserId, revokedAt: null },
    });

    const status =
      devices > 0
        ? NotificationPushStatus.pending
        : NotificationPushStatus.skipped_no_device;

    try {
      await client.notificationPush.create({
        data: {
          establishmentId: input.establishmentId,
          kind: input.kind,
          dedupeKey: input.dedupeKey,
          recipientUserId: input.recipientUserId,
          payload: input.message as unknown as Prisma.InputJsonValue,
          status,
        },
      });
    } catch (error) {
      // El hecho ya se encoló (reintento, reenvío o carrera): no se duplica.
      if (!isUniqueViolation(error)) throw error;
    }

    this.logger.raw.info(
      {
        event: 'notification_push.enqueued',
        pushKind: input.kind,
        status,
        dedupeKey: input.dedupeKey,
      },
      'notification_push_enqueued',
    );

    return status;
  }

  /**
   * Entrega las filas pendientes vencidas. Es idempotente y nunca propaga el
   * fallo de un destinatario: cada fila se resuelve por separado.
   */
  async dispatchPending(
    now: Date = new Date(),
    limit: number = DEFAULT_DISPATCH_LIMIT,
  ): Promise<DispatchSummary> {
    const rows = await this.prisma.notificationPush.findMany({
      where: {
        status: NotificationPushStatus.pending,
        OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
      },
      select: {
        id: true,
        recipientUserId: true,
        payload: true,
        attempts: true,
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: limit,
    });

    const summary: DispatchSummary = {
      sent: 0,
      skippedNoDevice: 0,
      retried: 0,
      failed: 0,
    };

    for (const row of rows) {
      const outcome = await this.deliverRow(row, now);
      if (outcome === NotificationPushStatus.sent) summary.sent += 1;
      else if (outcome === NotificationPushStatus.skipped_no_device) {
        summary.skippedNoDevice += 1;
      } else if (outcome === NotificationPushStatus.failed) summary.failed += 1;
      else summary.retried += 1;
    }

    return summary;
  }

  private async deliverRow(
    row: {
      id: string;
      recipientUserId: string;
      payload: Prisma.JsonValue;
      attempts: number;
    },
    now: Date,
  ): Promise<NotificationPushStatus> {
    const devices = await this.prisma.notificationDevice.findMany({
      where: { userId: row.recipientUserId, revokedAt: null },
      select: { token: true, platform: true },
    });

    if (devices.length === 0) {
      await this.markSkippedNoDevice(row.id);
      return NotificationPushStatus.skipped_no_device;
    }

    try {
      await this.transport.deliver(
        row.payload as unknown as PushMessage,
        devices,
      );
      await this.markSent(row.id, now);

      return NotificationPushStatus.sent;
    } catch (error) {
      return this.recordDeliveryFailure(row, error, now);
    }
  }

  /** Sin dispositivo activo la fila queda `skipped_no_device` y el aviso sigue. */
  private async markSkippedNoDevice(rowId: string): Promise<void> {
    await this.prisma.notificationPush.updateMany({
      where: {
        id: rowId,
        status: NotificationPushStatus.pending,
      },
      data: {
        status: NotificationPushStatus.skipped_no_device,
        failureReason: 'NO_DEVICE',
      },
    });
  }

  private async markSent(rowId: string, now: Date): Promise<void> {
    await this.prisma.notificationPush.updateMany({
      where: { id: rowId, status: NotificationPushStatus.pending },
      data: {
        status: NotificationPushStatus.sent,
        attempts: { increment: 1 },
        sentAt: now,
        failureReason: null,
        nextAttemptAt: null,
      },
    });
  }

  /**
   * Persiste el fallo con backoff acotado y lo registra. Devuelve el estado
   * que queda en la fila: `failed` cuando se agotaron los intentos.
   */
  private async recordDeliveryFailure(
    row: { id: string; attempts: number },
    error: unknown,
    now: Date,
  ): Promise<NotificationPushStatus> {
    const attempts = row.attempts + 1;
    const exhausted = attempts >= MAX_PUSH_ATTEMPTS;
    const failureReason = error instanceof Error ? error.name : 'UnknownError';

    await this.prisma.notificationPush.updateMany({
      where: { id: row.id, status: NotificationPushStatus.pending },
      data: {
        status: exhausted
          ? NotificationPushStatus.failed
          : NotificationPushStatus.pending,
        attempts,
        failureReason,
        nextAttemptAt: exhausted
          ? null
          : new Date(now.getTime() + retryDelayMs(attempts)),
      },
    });

    this.logger.raw.error(
      {
        event: 'notification_push.failed',
        pushId: row.id,
        attempts,
        exhausted,
        failureReason,
      },
      'notification_push_failed',
    );

    return exhausted
      ? NotificationPushStatus.failed
      : NotificationPushStatus.pending;
  }
}

/**
 * Comparación por unidad de código: los identificadores de plataforma son
 * claves técnicas, así que el orden no debe depender del locale del proceso.
 */
function compareCodeUnits(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** Backoff exponencial acotado entre 1 y 30 minutos. */
export function retryDelayMs(attempts: number): number {
  const exponent = Math.max(0, attempts - 1);
  return Math.min(RETRY_BASE_MS * 2 ** exponent, RETRY_MAX_MS);
}
