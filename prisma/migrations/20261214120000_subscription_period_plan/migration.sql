-- Plan con el que se cotizó cada período.
--
-- La renovación debe aplicar el plan que se compró (y se cobró) para el
-- período, no el que la suscripción tenga el día en que llega el webhook: entre
-- abrir el cobro y confirmarlo puede programarse un descenso. La columna queda
-- anulable para no romper períodos antiguos; el webhook cae al plan de la
-- suscripción cuando no está.

ALTER TABLE "subscription_periods" ADD COLUMN "plan_id" TEXT;

UPDATE "subscription_periods"
SET "plan_id" = "subscriptions"."plan_id"
FROM "subscriptions"
WHERE "subscriptions"."id" = "subscription_periods"."subscription_id";
