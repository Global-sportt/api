-- Un abono es el asiento del pago recibido: no puede desaparecer porque se
-- borre la cuenta del usuario que lo registró. La FK pasa de CASCADE a
-- SET NULL y la columna queda nullable, de modo que el historial de abonos del
-- crédito (y su `paid_minor`) sobrevive al borrado del autor.
ALTER TABLE "credit_payments"
  ALTER COLUMN "created_by_user_id" DROP NOT NULL;

ALTER TABLE "credit_payments"
  DROP CONSTRAINT "credit_payments_created_by_user_id_fkey";

ALTER TABLE "credit_payments"
  ADD CONSTRAINT "credit_payments_created_by_user_id_fkey"
  FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
