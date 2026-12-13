-- Reclamación de la recontratación, recuperable.
--
-- La recontratación de una suscripción vencida reclamaba la fila (`expired` →
-- `pending_payment`) y recién después abría el checkout y escribía el período.
-- Si el proceso moría entre la reclamación y el período —el contenedor se
-- reinicia, el gateway tarda, el proceso recibe SIGTERM—, la fila quedaba en
-- `pending_payment` sin período: no se podía pagar (nada que pagar), no se
-- podía recontratar (`SUBSCRIPTION_ALREADY_EXISTS`) y la sede quedaba atrapada
-- hasta que alguien la corrigiera a mano.
--
-- Esta columna marca el instante de la reclamación. Una reclamación sin
-- período cuyo margen venció es la de un proceso interrumpido y una petición
-- nueva la puede retomar con una actualización condicional sobre
-- `(status, updated_at)`; también distingue el período del contrato anterior
-- (anterior al instante reclamado) del que abre la reclamación.
--
-- Queda anulable y sin backfill: su valor solo tiene sentido mientras dura una
-- recontratación en vuelo.

ALTER TABLE "subscriptions" ADD COLUMN "recontract_claimed_at" TIMESTAMPTZ(6);
