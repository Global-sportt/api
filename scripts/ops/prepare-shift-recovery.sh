#!/usr/bin/env bash
# Ejecutar antes de migrar, con todos los escritores detenidos.
# No modifica la base de origen ni reutiliza una copia anterior.
set -euo pipefail
source_db=${PGDATABASE:?Defina PGDATABASE con la base anterior}
recovery_db=${1:?Indique un nombre nuevo para la base de recuperación}
for db in "$source_db" "$recovery_db"; do
  [[ "$db" =~ ^[a-zA-Z_][a-zA-Z0-9_]{0,62}$ ]] || { echo 'Nombre de base no válido' >&2; exit 1; }
done

preflight() {
  psql -X -v ON_ERROR_STOP=1 -d "$1" -At <<'SQL'
DO $$
BEGIN
  IF EXISTS (SELECT FROM public.shifts WHERE status = 'open') THEN
    RAISE EXCEPTION 'Quedan turnos abiertos';
  END IF;
  IF EXISTS (SELECT FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'shifts'
               AND column_name = 'opening_version') THEN
    RAISE EXCEPTION 'La base ya tiene el esquema de caja';
  END IF;
  -- SUM(bigint) produce numeric. Comprobar sin convertir a bigint antes del límite.
  IF EXISTS (
    SELECT 1 FROM public.shift_closes c
    CROSS JOIN LATERAL (
      SELECT COALESCE(SUM(p.total_minor), 0) AS sales
      FROM public.shift_close_payment_totals p
      WHERE p.shift_close_id = c.id AND p.payment_method = 'cash'
    ) p
    CROSS JOIN LATERAL (
      SELECT COALESCE(SUM(a.amount_minor), 0) AS adjustments
      FROM public.shift_close_adjustments a
      WHERE a.shift_close_id = c.id AND a.payment_method = 'cash'
    ) a
    WHERE p.sales NOT BETWEEN -9223372036854775808 AND 9223372036854775807
       OR p.sales + a.adjustments NOT BETWEEN -9223372036854775808 AND 9223372036854775807
  ) THEN
    RAISE EXCEPTION 'Hay cierres históricos de efectivo fuera del rango BIGINT. Revisar antes de migrar.';
  END IF;
END $$;
SELECT (SELECT count(*) FROM public.shifts),
       (SELECT count(*) FROM public.shift_closes),
       (SELECT count(*) FROM public._prisma_migrations);
SQL
}

if [[ $source_db == "$recovery_db" ]]; then
  echo 'La copia debe tener otro nombre.' >&2
  exit 1
fi

before=$(preflight "$source_db")
# Publicar el nombre solicitado solo tras validar. Un reintento nunca limpia
# el destino definitivo, ni siquiera si otro proceso lo creó mientras tanto.
staging=$(psql -X -qAt -v ON_ERROR_STOP=1 -d postgres -v dst="$recovery_db" <<'SQL'
SELECT 'shift_tmp_' || replace(gen_random_uuid()::text, '-', '')
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = :'dst');
SQL
)
[[ $staging =~ ^shift_tmp_[a-f0-9]{32}$ ]] || { echo 'El destino ya existe.' >&2; exit 1; }

created_oid=
cleanup_staging() {
  local status=$?
  if [[ $created_oid =~ ^[0-9]+$ ]]; then
    # Verificar identidad y nombre. No forzar la desconexión de otras sesiones.
    if ! psql -X -q -v ON_ERROR_STOP=1 -d postgres -v tmp="$staging" -v id="$created_oid" <<'SQL'
SELECT format('DROP DATABASE %I', datname) FROM pg_database
WHERE datname = :'tmp' AND oid = :'id'::oid AND datdba = current_user::regrole
\gexec
SQL
    then
      echo "No se pudo limpiar la copia provisional $staging (OID $created_oid)." >&2
    fi
  fi
  exit "$status"
}
trap cleanup_staging EXIT

# PostgreSQL rechaza la copia si aún hay sesiones en el origen.
created_oid=$(psql -X -qAt -v ON_ERROR_STOP=1 -d postgres -v src="$source_db" -v tmp="$staging" <<'SQL'
CREATE DATABASE :"tmp" TEMPLATE :"src" ALLOW_CONNECTIONS false;
SELECT oid FROM pg_database WHERE datname = :'tmp';
SQL
)
[[ $created_oid =~ ^[0-9]+$ ]]
psql -X -v ON_ERROR_STOP=1 -d postgres -v tmp="$staging" <<'SQL'
REVOKE CONNECT ON DATABASE :"tmp" FROM PUBLIC;
ALTER DATABASE :"tmp" ALLOW_CONNECTIONS true;
SQL
after=$(preflight "$staging")
[[ "$before" == "$after" ]] || { echo 'La copia no coincide con el origen' >&2; exit 1; }
psql -X -v ON_ERROR_STOP=1 -d postgres -v tmp="$staging" -v dst="$recovery_db" <<'SQL'
ALTER DATABASE :"tmp" RENAME TO :"dst";
SQL
trap - EXIT
echo "Copia previa verificada en $recovery_db. Mantener los escritores detenidos."
