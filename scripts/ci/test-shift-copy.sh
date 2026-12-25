#!/usr/bin/env bash
# En la base desechable de CI, public aún tiene un historial desbordado.
set -euo pipefail
migration=prisma/migrations/20261217180000_shift_opening_cash/migration.sql
psql -X -v ON_ERROR_STOP=1 <<'SQL'
CREATE SCHEMA cu_suite;
CREATE TABLE cu_suite.shifts (LIKE public.shifts);
CREATE TABLE cu_suite.shift_closes (LIKE public.shift_closes);
CREATE TABLE cu_suite.shift_close_payment_totals (LIKE public.shift_close_payment_totals);
CREATE TABLE cu_suite.shift_close_adjustments (LIKE public.shift_close_adjustments);
INSERT INTO cu_suite.shifts VALUES ('closed');
SQL
PGOPTIONS='-c search_path=cu_suite' psql -X -v ON_ERROR_STOP=1 -f "$migration"
psql -X -v ON_ERROR_STOP=1 -c 'SELECT opening_cash_minor FROM cu_suite.shifts'
test "$(psql -X -Atc "SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='shifts' AND column_name='opening_cash_minor'")" = 0

psql -X -v ON_ERROR_STOP=1 <<'SQL'
UPDATE shift_close_adjustments SET amount_minor = -1;
-- Forzar una diferencia de recuento únicamente al conectarse a la copia.
ALTER TABLE _prisma_migrations RENAME TO original_history;
CREATE VIEW _prisma_migrations AS SELECT current_database() AS id WHERE current_database() = 'caja_anterior';
SQL
tool=scripts/ops/prepare-shift-recovery.sh
if bash "$tool" caja_respaldo >failure.log 2>&1; then exit 1; fi
grep -F 'La copia no coincide' failure.log
test "$(psql -X -Atc "SELECT count(*) FROM pg_database WHERE datname = 'caja_respaldo' OR datname ~ '^shift_tmp_'")" = 0
psql -X -v ON_ERROR_STOP=1 <<'SQL'
DROP VIEW _prisma_migrations;
ALTER TABLE original_history RENAME TO _prisma_migrations;
SQL
bash "$tool" caja_respaldo
oid=$(psql -X -Atc "SELECT oid FROM pg_database WHERE datname='caja_respaldo'")
test -n "$oid"
if bash "$tool" caja_respaldo; then exit 1; fi
test "$oid" = "$(psql -X -Atc "SELECT oid FROM pg_database WHERE datname='caja_respaldo'")"
