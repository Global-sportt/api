-- Plan con el que se cotizó cada período.
--
-- La renovación debe aplicar el plan que se compró (y se cobró) para el
-- período, no el que la suscripción tenga el día en que llega el webhook: entre
-- abrir el cobro y confirmarlo puede programarse un ascenso o un descenso.
--
-- La columna queda anulable **sin backfill a propósito**. Rellenar los períodos
-- históricos con `subscriptions.plan_id` escribiría como evidencia el plan
-- vigente hoy, que puede no ser el que se pagó: una renovación Básica pendiente
-- de una sede que ya ascendió a Premium quedaría registrada como Premium y el
-- webhook la aplicaría. Sin evidencia el valor es NULL y la aplicación resuelve
-- el plan con lo que sí se persistió al abrir el período (su importe y la
-- periodicidad), sin ascender a nadie por suposición.

ALTER TABLE "subscription_periods" ADD COLUMN "plan_id" TEXT;
