-- Efectivo con el que arranca la caja del turno. Los turnos ya abiertos
-- quedan en 0: no había un valor declarado al abrirlos.
ALTER TABLE "shifts"
  ADD COLUMN "opening_cash_minor" BIGINT NOT NULL DEFAULT 0;

ALTER TABLE "shifts"
  ADD CONSTRAINT "shifts_opening_cash_minor_check"
  CHECK ("opening_cash_minor" >= 0) NOT VALID;
