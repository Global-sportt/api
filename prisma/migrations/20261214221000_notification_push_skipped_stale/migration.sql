-- El outbox revalida el hecho antes de entregar (también en los reintentos).
-- Una fila cuyo recordatorio ya no aplica se cierra sin entrega ni reintento.
ALTER TYPE "NotificationPushStatus" ADD VALUE 'skipped_stale';
