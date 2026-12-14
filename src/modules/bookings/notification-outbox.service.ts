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
import { reminderSkipReason } from './booking-reminder-policy';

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

/**
 * Ventana en la que una fila reclamada por un despachador no se vuelve a
 * tomar. Si el proceso muere después de reclamar, la fila queda `pending` con
 * `nextAttemptAt` vencido y el siguiente despacho la retoma.
 */
export const OUTBOX_CLAIM_LEASE_MS = 5 * 60_000;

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
  /** Otra instancia reclamó la fila (o cambió de estado) antes de entregarla. */
  skippedBusy: number;
  /**
   * El hecho ya no aplica al entregar: reserva cancelada, destinatario
   * cambiado o recordatorio vencido. No se entrega ni se reintenta.
   */
  skippedStale: number;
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
   *
   * `createMany … skipDuplicates` resuelve el duplicado con
   * `ON CONFLICT DO NOTHING`: a diferencia de un `create` que falla y se
   * captura, no deja la transacción en aborto (`25P02`) cuando el hecho
   * original, el aviso y el push comparten transacción.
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

    const inserted = await client.notificationPush.createMany({
      data: [
        {
          establishmentId: input.establishmentId,
          kind: input.kind,
          dedupeKey: input.dedupeKey,
          recipientUserId: input.recipientUserId,
          payload: input.message as unknown as Prisma.InputJsonValue,
          status,
        },
      ],
      skipDuplicates: true,
    });

    this.logger.raw.info(
      {
        event: 'notification_push.enqueued',
        pushKind: input.kind,
        status,
        dedupeKey: input.dedupeKey,
        deduplicated: inserted.count === 0,
      },
      'notification_push_enqueued',
    );

    return status;
  }

  /**
   * Entrega las filas pendientes vencidas. Es idempotente y nunca propaga el
   * fallo de un destinatario: cada fila se resuelve por separado. Cada fila se
   * reclama antes de entregarla, así dos despachos concurrentes (el intervalo
   * del proceso o dos instancias) no envían el mismo push dos veces.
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
        kind: true,
        dedupeKey: true,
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
      skippedBusy: 0,
      skippedStale: 0,
      retried: 0,
      failed: 0,
    };

    for (const row of rows) {
      const outcome = await this.deliverRow(row, now);
      if (outcome === NotificationPushStatus.sent) summary.sent += 1;
      else if (outcome === NotificationPushStatus.skipped_no_device) {
        summary.skippedNoDevice += 1;
      } else if (outcome === NotificationPushStatus.skipped_stale) {
        summary.skippedStale += 1;
      } else if (outcome === NotificationPushStatus.failed) summary.failed += 1;
      else if (outcome === null) summary.skippedBusy += 1;
      else summary.retried += 1;
    }

    return summary;
  }

  private async deliverRow(
    row: {
      id: string;
      kind: NotificationPushKind;
      dedupeKey: string;
      recipientUserId: string;
      payload: Prisma.JsonValue;
      attempts: number;
    },
    now: Date,
  ): Promise<NotificationPushStatus | null> {
    const attempts = row.attempts + 1;
    const claimed = await this.claim(row.id, attempts, now);

    if (!claimed) return null;

    // El hecho se revalida en cada entrega, también en los reintentos: entre
    // el encolado y este punto la reserva pudo cancelarse, el destinatario
    // pudo cambiar o el recordatorio pudo vencer. Una fila que ya no aplica
    // se cierra sin tocar el transporte y sin volver a reintentarse.
    const staleReason = await this.reminderStaleReason(row, now);

    if (staleReason) {
      await this.markSkippedStale(row.id, staleReason);
      return NotificationPushStatus.skipped_stale;
    }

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
      return this.recordDeliveryFailure(row.id, attempts, error, now);
    }
  }

  /**
   * Revalida el hecho de un push de recordatorio justo antes de entregarlo.
   *
   * El `dedupeKey` ya identifica el recordatorio (`booking_reminder:<id>`), así
   * que no hace falta otra referencia. Se lee la reserva actual y se aplica la
   * misma regla de vigencia que usó el despacho del recordatorio, incluida la
   * tolerancia de inicio. Devuelve `null` para los demás tipos de push: su
   * entrega no cambia.
   */
  private async reminderStaleReason(
    row: {
      kind: NotificationPushKind;
      dedupeKey: string;
      recipientUserId: string;
    },
    now: Date,
  ): Promise<string | null> {
    if (row.kind !== NotificationPushKind.booking_reminder) return null;

    const reminderId = bookingReminderIdFromDedupeKey(row.dedupeKey);
    if (!reminderId) return 'REMINDER_MISSING';

    const reminder = await this.prisma.bookingReminder.findUnique({
      where: { id: reminderId },
      select: {
        kind: true,
        booking: {
          select: { playerId: true, status: true, startsAt: true },
        },
      },
    });

    if (!reminder) return 'REMINDER_MISSING';
    if (reminder.booking.playerId !== row.recipientUserId) {
      return 'RECIPIENT_CHANGED';
    }

    return reminderSkipReason(reminder, now);
  }

  /** Cierra la fila sin entrega ni reintento: el hecho ya no aplica. */
  private async markSkippedStale(
    rowId: string,
    reason: string,
  ): Promise<void> {
    await this.prisma.notificationPush.updateMany({
      where: { id: rowId, status: NotificationPushStatus.pending },
      data: {
        status: NotificationPushStatus.skipped_stale,
        failureReason: reason,
        nextAttemptAt: null,
      },
    });

    this.logger.raw.info(
      {
        event: 'notification_push.stale',
        pushId: rowId,
        reason,
      },
      'notification_push_stale',
    );
  }

  /**
   * Reclama la fila con un bloqueo optimista sobre `attempts`: solo el
   * despachador que encuentra el valor que leyó gana el `UPDATE`. El perdedor
   * no entrega ni toca la fila, así el push nunca sale dos veces.
   */
  private async claim(
    rowId: string,
    attempts: number,
    now: Date,
  ): Promise<boolean> {
    const claimed = await this.prisma.notificationPush.updateMany({
      where: {
        id: rowId,
        status: NotificationPushStatus.pending,
        attempts: attempts - 1,
        OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
      },
      data: {
        attempts,
        nextAttemptAt: new Date(now.getTime() + OUTBOX_CLAIM_LEASE_MS),
      },
    });

    return claimed.count === 1;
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
        sentAt: now,
        failureReason: null,
        nextAttemptAt: null,
      },
    });
  }

  /**
   * Persiste el fallo con backoff acotado y lo registra. `attempts` es el
   * número ya reclamado antes de entregar, así el reintento no cuenta dos
   * veces el mismo intento. Devuelve el estado que queda en la fila: `failed`
   * cuando se agotaron los intentos.
   */
  private async recordDeliveryFailure(
    rowId: string,
    attempts: number,
    error: unknown,
    now: Date,
  ): Promise<NotificationPushStatus> {
    const exhausted = attempts >= MAX_PUSH_ATTEMPTS;
    const failureReason = error instanceof Error ? error.name : 'UnknownError';

    await this.prisma.notificationPush.updateMany({
      where: { id: rowId, status: NotificationPushStatus.pending },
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
        pushId: rowId,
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

/**
 * Forma exacta del `dedupeKey` de un recordatorio. Se limita a UUID para que
 * un valor corrupto no llegue nunca a una consulta con `::uuid`.
 */
const BOOKING_REMINDER_DEDUPE_KEY =
  /^booking_reminder:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** Id del recordatorio referenciado por el `dedupeKey`, o `null`. */
function bookingReminderIdFromDedupeKey(dedupeKey: string): string | null {
  const match = BOOKING_REMINDER_DEDUPE_KEY.exec(dedupeKey);
  return match ? match[1] : null;
}

/** Backoff exponencial acotado entre 1 y 30 minutos. */
export function retryDelayMs(attempts: number): number {
  const exponent = Math.max(0, attempts - 1);
  return Math.min(RETRY_BASE_MS * 2 ** exponent, RETRY_MAX_MS);
}
