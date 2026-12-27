\set ON_ERROR_STOP on
-- Ejecutar como operador con los escritores de la sede detenidos.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL search_path = pg_catalog, public;
SELECT id AS locked_shift FROM public.shifts
WHERE id = :'shift_id'::uuid AND establishment_id = :'venue_id'::uuid
  AND opening_version = :'version'::integer AND status = 'open' AND NOT legacy_recovery
  AND (cash_count_id IS NULL OR responsible_user_id <> :'reviewer_id'::uuid)
FOR UPDATE
\gset
-- Si el turno no coincide, \gset aborta. Para renovar se exige otro recuento.
DELETE FROM shift_legacy_backup.approved_close WHERE shift_id = :'locked_shift'::uuid;
INSERT INTO shift_legacy_backup.approved_close
  (shift_id, establishment_id, opening_version, reviewer_id, counted, expires_at,
   cash_count_id, declared_cash_minor, declared_at)
SELECT id, establishment_id, opening_version, :'reviewer_id'::uuid, :'counted'::bigint,
       clock_timestamp() + interval '15 minutes', cash_count_id, declared_cash_minor, declared_at
FROM public.shifts WHERE id = :'locked_shift'::uuid;
COMMIT;
