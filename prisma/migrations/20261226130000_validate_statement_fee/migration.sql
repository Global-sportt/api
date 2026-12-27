-- Validar en otra transacción después de liberar el bloqueo de ADD CONSTRAINT.
ALTER TABLE "subscription_charges" VALIDATE CONSTRAINT "subscription_statement_fee_range";
