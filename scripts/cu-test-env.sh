#!/usr/bin/env bash
#
# Entorno PostgreSQL efímero para pruebas de los integradores API (CU-DB).
#
#   scripts/cu-test-env.sh up              arranca el contenedor (127.0.0.1, memoria limitada)
#   scripts/cu-test-env.sh suite smoke     crea un esquema aislado para una suite
#   scripts/cu-test-env.sh run smoke -- npm run test:e2e
#   scripts/cu-test-env.sh psql smoke      abre psql contra el esquema de la suite
#   scripts/cu-test-env.sh reset smoke     borra y recrea el esquema (datos limpios)
#   scripts/cu-test-env.sh status          estado del contenedor y recursos
#   scripts/cu-test-env.sh down            elimina contenedor, volumen y credenciales
#
# Aislamiento: contenedor, volumen, puerto y lock propios (cu-reservas-pg,
# 54347), de modo que convive con otros entornos efímeros del host sin
# compartir esquema ni credenciales.
#
# Garantías:
#   - Puerto publicado solo en 127.0.0.1 (nunca 0.0.0.0).
#   - Contenedor con --memory/--memory-swap/--cpus/--pids-limit.
#   - Credenciales aleatorias por arranque, guardadas en .cu-test/ (0600,
#     ignorado por git) y nunca impresas por este script.
#   - Cada suite usa la MISMA base `reservas_test` (el guard de e2e la acepta)
#     pero un esquema distinto (`cu_<suite>`), así que no hay que activar
#     ALLOW_NON_TEST_DATABASE.
#   - `run` toma flock /tmp/cu-api-test.lock, de modo que dos suites no compiten
#     por CPU/RAM ni por el mismo esquema.
#
# Variables opcionales:
#   CU_TEST_PORT (54329), CU_TEST_CONTAINER (cu-test-postgres),
#   CU_TEST_IMAGE (postgres:16-alpine), CU_TEST_MEMORY (768m),
#   CU_TEST_CPUS (1), CU_TEST_STATE_DIR (.cu-test), CU_TEST_LOCK.
#
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

CONTAINER="${CU_TEST_CONTAINER:-cu-reservas-pg}"
IMAGE="${CU_TEST_IMAGE:-postgres:16-alpine}"
HOST_PORT="${CU_TEST_PORT:-54347}"
MEMORY="${CU_TEST_MEMORY:-768m}"
CPUS="${CU_TEST_CPUS:-1}"
STATE_DIR="${CU_TEST_STATE_DIR:-$REPO_ROOT/.cu-test}"
LOCK_FILE="${CU_TEST_LOCK:-/tmp/cu-reservas-test.lock}"

DB_NAME="reservas_test"
DB_USER="reservas"
VOLUME="${CONTAINER}-data"
PG_ENV_FILE="$STATE_DIR/postgres.env"

die() {
  printf 'cu-test-env: %s\n' "$1" >&2
  exit 1
}

need() {
  command -v "$1" >/dev/null 2>&1 || die "falta el comando '$1'"
}

load_pg_env() {
  [ -f "$PG_ENV_FILE" ] || die "no hay entorno: ejecuta primero '$0 up'"
  set -a
  # shellcheck disable=SC1090
  . "$PG_ENV_FILE"
  set +a
}

suite_schema() {
  local suite="$1"
  case "$suite" in
    ''|*[!a-z0-9_]*) die "nombre de suite inválido: usa [a-z0-9_]" ;;
  esac
  [ "${#suite}" -le 24 ] || die "nombre de suite demasiado largo (máx. 24)"
  printf 'cu_%s' "$suite"
}

suite_env_file() {
  printf '%s/suite-%s.env' "$STATE_DIR" "$1"
}

suite_url() {
  local suite="$1"
  printf 'postgresql://%s:%s@127.0.0.1:%s/%s?schema=%s' \
    "$DB_USER" "$POSTGRES_PASSWORD" "$HOST_PORT" "$DB_NAME" "$(suite_schema "$suite")"
}

redact_url() {
  sed -E 's#(://[^:@/]+):[^@]*@#\1:***@#'
}

pg_exec() {
  docker exec -i -e PGPASSWORD "$CONTAINER" \
    psql -v ON_ERROR_STOP=1 -U "$DB_USER" -d "$DB_NAME" "$@"
}

wait_ready() {
  local tries="${1:-60}"
  for _ in $(seq 1 "$tries"); do
    if docker exec "$CONTAINER" pg_isready -U "$DB_USER" -d "$DB_NAME" >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done
  die "PostgreSQL no respondió en ${tries}s; revisa 'docker logs $CONTAINER'"
}

cmd_up() {
  need docker
  need openssl

  if docker inspect "$CONTAINER" >/dev/null 2>&1; then
    if [ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER")" != "true" ]; then
      docker start "$CONTAINER" >/dev/null
    fi
    wait_ready
    printf 'contenedor %s ya estaba creado; arriba en 127.0.0.1:%s/%s\n' \
      "$CONTAINER" "$HOST_PORT" "$DB_NAME"
    return 0
  fi

  mkdir -p "$STATE_DIR"
  chmod 700 "$STATE_DIR"

  # Contraseña nueva por arranque; nunca se imprime ni se pasa por argv.
  umask 077
  {
    printf 'POSTGRES_USER=%s\n' "$DB_USER"
    printf 'POSTGRES_PASSWORD=%s\n' "$(openssl rand -hex 24)"
    printf 'POSTGRES_DB=%s\n' "$DB_NAME"
  } >"$PG_ENV_FILE"
  chmod 600 "$PG_ENV_FILE"

  docker run -d \
    --name "$CONTAINER" \
    --label cu-test=ephemeral \
    --memory "$MEMORY" --memory-swap "$MEMORY" --cpus "$CPUS" --pids-limit 256 \
    -p "127.0.0.1:${HOST_PORT}:5432" \
    -v "${VOLUME}:/var/lib/postgresql/data" \
    --env-file "$PG_ENV_FILE" \
    "$IMAGE" \
    -c shared_buffers=128MB \
    -c work_mem=8MB \
    -c maintenance_work_mem=64MB \
    -c max_connections=25 \
    -c fsync=off \
    -c synchronous_commit=off \
    -c full_page_writes=off \
    -c jit=off >/dev/null

  wait_ready
  printf 'contenedor %s arriba en 127.0.0.1:%s/%s (mem=%s, cpus=%s)\n' \
    "$CONTAINER" "$HOST_PORT" "$DB_NAME" "$MEMORY" "$CPUS"
}

cmd_suite() {
  local suite="${1:-}"
  [ -n "$suite" ] || die "uso: $0 suite <nombre>"
  load_pg_env
  local schema
  schema="$(suite_schema "$suite")"

  pg_exec -q -c "CREATE SCHEMA IF NOT EXISTS \"$schema\"" >/dev/null

  local env_file
  env_file="$(suite_env_file "$suite")"
  umask 077
  {
    printf 'CU_SUITE=%s\n' "$suite"
    printf 'CU_SUITE_SCHEMA=%s\n' "$schema"
    printf 'TEST_DATABASE_URL=%s\n' "$(suite_url "$suite")"
  } >"$env_file"
  chmod 600 "$env_file"

  printf 'suite %s lista: TEST_DATABASE_URL=%s (archivo %s)\n' \
    "$suite" "$(suite_url "$suite" | redact_url)" "$env_file"
}

cmd_run() {
  local suite="${1:-}"
  shift || true
  [ "$#" -gt 0 ] || die "uso: $0 run <suite> -- <comando...>"
  if [ "$1" = "--" ]; then shift; fi
  [ "$#" -gt 0 ] || die "uso: $0 run <suite> -- <comando...>"

  load_pg_env
  local env_file
  env_file="$(suite_env_file "$suite")"
  [ -f "$env_file" ] || die "la suite '$suite' no existe; ejecuta '$0 suite $suite'"

  # shellcheck disable=SC1090
  set -a; . "$env_file"; set +a
  export TEST_DATABASE_URL
  # En este entorno el único destino válido es la suite; nunca se hereda un
  # DATABASE_URL externo.
  export DATABASE_URL="$TEST_DATABASE_URL"

  cd "$REPO_ROOT"
  # Un solo worker: serializa suites que comparten contenedor.
  exec flock "$LOCK_FILE" "$@"
}

cmd_psql() {
  local suite="${1:-}"
  [ -n "$suite" ] || die "uso: $0 psql <suite>"
  load_pg_env
  local schema
  schema="$(suite_schema "$suite")"
  exec docker exec -it -e PGPASSWORD -e PGOPTIONS="-c search_path=$schema" \
    "$CONTAINER" psql -U "$DB_USER" -d "$DB_NAME"
}

cmd_reset() {
  local suite="${1:-}"
  [ -n "$suite" ] || die "uso: $0 reset <suite>"
  load_pg_env
  local schema
  schema="$(suite_schema "$suite")"
  pg_exec -q -c "DROP SCHEMA IF EXISTS \"$schema\" CASCADE" >/dev/null
  pg_exec -q -c "CREATE SCHEMA \"$schema\"" >/dev/null
  printf 'suite %s reiniciada (%s vacío)\n' "$suite" "$schema"
}

cmd_status() {
  need docker
  if ! docker inspect "$CONTAINER" >/dev/null 2>&1; then
    printf 'contenedor %s: no existe\n' "$CONTAINER"
    return 1
  fi
  docker inspect "$CONTAINER" \
    --format 'contenedor {{.Name}} estado={{.State.Status}} mem={{.HostConfig.Memory}}B puerto={{range $p, $b := .NetworkSettings.Ports}}{{$p}}->{{range $b}}{{.HostIp}}:{{.HostPort}}{{end}}{{end}}'
  docker exec "$CONTAINER" pg_isready -U "$DB_USER" -d "$DB_NAME" || true
}

cmd_down() {
  need docker
  local removed=0
  if docker inspect "$CONTAINER" >/dev/null 2>&1; then
    docker rm -f "$CONTAINER" >/dev/null && removed=1
  fi
  if docker volume inspect "$VOLUME" >/dev/null 2>&1; then
    docker volume rm -f "$VOLUME" >/dev/null && removed=1 || true
  fi
  rm -rf "$STATE_DIR"
  printf 'recursos eliminados: contenedor=%s volumen=%s (cambios=%s)\n' \
    "$CONTAINER" "$VOLUME" "$removed"
}

case "${1:-}" in
  up) cmd_up ;;
  suite) shift; cmd_suite "$@" ;;
  run) shift; cmd_run "$@" ;;
  psql) shift; cmd_psql "$@" ;;
  reset) shift; cmd_reset "$@" ;;
  status) cmd_status ;;
  down) cmd_down ;;
  *)
    sed -n '2,30p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
    exit 2
    ;;
esac
