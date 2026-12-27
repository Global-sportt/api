-- Conservar las fotos existentes sin reescribir la tabla. Solo los importes
-- fuera de BIGINT necesitan una columna extendida. NOT VALID evita el barrido
-- histórico y comprueba todas las escrituras posteriores.
ALTER TABLE public.shift_closes
  ADD COLUMN expected_cash_wide numeric(20,0),
  ADD COLUMN cash_difference_wide numeric(20,0),
  ALTER COLUMN expected_cash_minor DROP NOT NULL,
  ADD CONSTRAINT shift_close_one_expected CHECK (
    num_nonnulls(expected_cash_minor, expected_cash_wide) = 1
  ) NOT VALID,
  ADD CONSTRAINT shift_close_one_difference CHECK (
    num_nonnulls(cash_difference_minor, cash_difference_wide) <= 1
  ) NOT VALID;
