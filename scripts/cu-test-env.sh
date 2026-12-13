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
#   - Propiedad verificada antes de reutilizar o borrar: el contenedor y el
#     volumen llevan la label `cu-test.owner=<id del checkout>` y `.cu-test/`
#     guarda el mismo id en `.owner`. Si el recurso existe y no es de este
#     checkout, el script se niega: nunca reutiliza ni elimina recursos ajenos.
#   - `run`, `reset` y `down` toman el MISMO flock (`.cu-test/lock` por
#     defecto), así que dos suites no compiten por CPU/RAM ni por el mismo
#     esquema y nadie reinicia el esquema mientras corre una suite. El lock se
#     rechaza si es un enlace simbólico o de otro usuario (nada en /tmp).
#   - `down` conserva `.cu-test/` (credenciales) si Docker falla a mitad:
#     primero elimina contenedor y volumen, y solo entonces borra el estado.
#     Del estado solo elimina los ficheros que creó este script; cualquier
#     contenido ajeno se conserva y el directorio no se borra.
#   - La extensión `btree_gist` se fija en `public` antes de migrar: es de la
#     base, y si viviera dentro del esquema de una suite, `reset` la borraría
#     con CASCADE y arrastraría constraints de las otras suites.
#   - `reset` solo reinicia suites registradas por este checkout y solo el
#     esquema anotado en su archivo `suite-<nombre>.env` (nunca `public` ni
#     otro esquema, aunque la base sea compartida).
#
# Variables opcionales:
#   CU_TEST_PORT (54347), CU_TEST_CONTAINER (cu-reservas-pg),
#   CU_TEST_IMAGE (postgres:16-alpine), CU_TEST_MEMORY (768m),
#   CU_TEST_CPUS (1), CU_TEST_STATE_DIR (.cu-test), CU_TEST_LOCK
#   (.cu-test/lock), CU_TEST_LOCK_TIMEOUT (30 s; reset/down esperan como
#   máximo ese tiempo por el lock).
#
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

CONTAINER="${CU_TEST_CONTAINER:-cu-reservas-pg}"
IMAGE="${CU_TEST_IMAGE:-postgres:16-alpine}"
HOST_PORT="${CU_TEST_PORT:-54347}"
MEMORY="${CU_TEST_MEMORY:-768m}"
CPUS="${CU_TEST_CPUS:-1}"
STATE_DIR="${CU_TEST_STATE_DIR:-$REPO_ROOT/.cu-test}"
# El script hace `cd "$REPO_ROOT"` antes de correr una suite: el estado y el
# lock se resuelven a rutas absolutas desde el arranque.
case "$STATE_DIR" in
  /*) ;;
  *) STATE_DIR="$PWD/$STATE_DIR" ;;
esac
LOCK_FILE="${CU_TEST_LOCK:-$STATE_DIR/lock}"
case "$LOCK_FILE" in
  /*) ;;
  *) LOCK_FILE="$PWD/$LOCK_FILE" ;;
esac
LOCK_TIMEOUT="${CU_TEST_LOCK_TIMEOUT:-30}"

DB_NAME="reservas_test"
DB_USER="reservas"
VOLUME="${CONTAINER}-data"
PG_ENV_FILE="$STATE_DIR/postgres.env"
OWNER_MARKER="$STATE_DIR/.owner"

# --- Propiedad de los recursos ---------------------------------------------
# El id deriva de la ruta del checkout: dos clones en el mismo host tienen
# contenedores con nombres distintos y, aun con el mismo nombre, no se pisan.
OWNER_LABEL="cu-test.owner"
KIND_LABEL="cu-test"

owner_id() {
  local hash
  if command -v sha256sum >/dev/null 2>&1; then
    hash="$(printf '%s' "$REPO_ROOT" | sha256sum | cut -d' ' -f1)"
  else
    hash="$(printf '%s' "$REPO_ROOT" | cksum | tr -s ' ' '-')"
  fi
  printf '%.16s' "$hash"
}
OWNER_ID="$(owner_id)"

die() {
  printf 'cu-test-env: %s\n' "$1" >&2
  exit 1
}

need() {
  command -v "$1" >/dev/null 2>&1 || die "falta el comando '$1'"
}

state_dir_owner() {
  [ -f "$OWNER_MARKER" ] || return 1
  head -n 1 "$OWNER_MARKER"
}

# Un directorio de estado solo es reutilizable si lo creó este checkout (o si
# está vacío, caso de un `mkdir` interrumpido). Si tiene contenido sin marker,
# es de otro entorno y no se toca.
require_own_state_dir() {
  local owner
  [ -e "$STATE_DIR" ] || return 0
  [ -d "$STATE_DIR" ] && [ ! -L "$STATE_DIR" ] ||
    die "'$STATE_DIR' existe y no es un directorio; no lo reutilizo ni lo borro"
  [ -O "$STATE_DIR" ] ||
    die "'$STATE_DIR' pertenece a otro usuario; no lo reutilizo ni lo borro"

  if [ -f "$OWNER_MARKER" ]; then
    owner="$(state_dir_owner)" || die "no se pudo leer '$OWNER_MARKER'"
    [ "$owner" = "$OWNER_ID" ] ||
      die "'$STATE_DIR' pertenece a otro checkout ($owner ≠ $OWNER_ID); no lo reutilizo ni lo borro"
    return 0
  fi

  if [ -n "$(ls -A "$STATE_DIR" 2>/dev/null)" ]; then
    die "'$STATE_DIR' tiene contenido sin '$OWNER_MARKER'; no lo reutilizo ni lo borro. Si sabes que es tuyo, revísalo y elimínalo a mano"
  fi
}

ensure_state_dir() {
  require_own_state_dir
  if [ ! -d "$STATE_DIR" ]; then
    (umask 077 && mkdir -p "$STATE_DIR")
  fi
  chmod 700 "$STATE_DIR"
  if [ ! -f "$OWNER_MARKER" ]; then
    (umask 077 && printf '%s\n%s\n' "$OWNER_ID" "$CONTAINER" >"$OWNER_MARKER")
    chmod 600 "$OWNER_MARKER"
  fi
}

# --- Lock compartido --------------------------------------------------------
# El lock vive dentro del estado (0700). Se rechaza cualquier archivo que no
# sea un fichero regular de este usuario para no seguir enlaces simbólicos.
verify_lock_file() {
  local dir
  dir="$(dirname "$LOCK_FILE")"
  [ -d "$dir" ] || die "el directorio del lock no existe: $dir"
  [ -O "$dir" ] || die "el directorio del lock '$dir' es de otro usuario"
  if [ -e "$LOCK_FILE" ] || [ -L "$LOCK_FILE" ]; then
    [ -L "$LOCK_FILE" ] && die "el lock '$LOCK_FILE' es un enlace simbólico; no lo uso"
    [ -f "$LOCK_FILE" ] || die "el lock '$LOCK_FILE' no es un fichero regular; no lo uso"
    [ -O "$LOCK_FILE" ] || die "el lock '$LOCK_FILE' pertenece a otro usuario"
  fi
  (umask 077 && : >>"$LOCK_FILE")
}

# lock_acquire [block|<segundos>]: `block` espera indefinidamente (run);
# un número es el máximo que esperan las acciones destructivas.
lock_acquire() {
  local mode="${1:-$LOCK_TIMEOUT}"
  [ -d "$STATE_DIR" ] || return 0
  verify_lock_file
  exec 9>>"$LOCK_FILE"
  if [ "$mode" = "block" ]; then
    flock 9 || die "no se pudo tomar el lock '$LOCK_FILE'"
  else
    flock -w "$mode" 9 ||
      die "otra operación del entorno mantiene el lock '$LOCK_FILE'; reintenta cuando termine"
  fi
}

# --- Docker e introspección -------------------------------------------------

container_owner() {
  docker inspect -f "{{ index .Config.Labels \"$OWNER_LABEL\" }}" "$CONTAINER" 2>/dev/null || true
}

container_host_port() {
  docker inspect -f '{{range $p, $b := .NetworkSettings.Ports}}{{range $b}}{{.HostPort}}{{end}}{{end}}' \
    "$CONTAINER" 2>/dev/null || true
}

volume_owner() {
  docker volume inspect -f "{{ index .Labels \"$OWNER_LABEL\" }}" "$VOLUME" 2>/dev/null || true
}

require_own_container() {
  local owner
  owner="$(container_owner)"
  [ "$owner" = "$OWNER_ID" ] ||
    die "el contenedor '$CONTAINER' existe pero no es de este checkout (label $OWNER_LABEL=${owner:-<ausente>}); no lo reutilizo ni lo elimino"
}

require_own_volume() {
  local owner
  owner="$(volume_owner)"
  [ "$owner" = "$OWNER_ID" ] ||
    die "el volumen '$VOLUME' existe pero no es de este checkout (label $OWNER_LABEL=${owner:-<ausente>}); no lo reutilizo ni lo elimino"
}

load_pg_env() {
  require_own_state_dir
  [ -f "$PG_ENV_FILE" ] || die "no hay entorno: ejecuta primero '$0 up'"
  if docker inspect "$CONTAINER" >/dev/null 2>&1; then
    require_own_container
  else
    die "el contenedor '$CONTAINER' no existe: ejecuta '$0 up'"
  fi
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

urlencode_value() {
  printf '%s' "$1" |
    sed -e 's/%/%25/g' -e 's/@/%40/g' -e 's/:/%3A/g' -e 's#/#%2F#g' \
      -e 's/?/%3F/g' -e 's/#/%23/g' -e 's/&/%26/g' -e 's/ /%20/g'
}

suite_url() {
  local suite="$1"
  printf 'postgresql://%s:%s@127.0.0.1:%s/%s?schema=%s' \
    "$DB_USER" "$(urlencode_value "$POSTGRES_PASSWORD")" "$HOST_PORT" "$DB_NAME" \
    "$(suite_schema "$suite")"
}

redact_url() {
  sed -E 's#(://[^:@/]+):[^@]*@#\1:***@#'
}

pg_exec() {
  # La contraseña viaja por el entorno de `docker exec`, no por argv.
  export PGPASSWORD="$POSTGRES_PASSWORD"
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

# `btree_gist` es una extensión de la BASE, no del esquema. Si la instala la
# primera suite, `DROP SCHEMA ... CASCADE` de `reset` la borra y arrastra las
# constraints de exclusión de las demás suites. Se fija en `public` antes de
# migrar para que borrar el esquema de una suite no toque a las otras.
ensure_shared_extension() {
  local current
  current="$(pg_exec -q -tA -c "SELECT n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'btree_gist'" | tr -d '[:space:]')"
  if [ -z "$current" ]; then
    pg_exec -q -c "CREATE EXTENSION IF NOT EXISTS btree_gist SCHEMA public" >/dev/null
  elif [ "$current" != "public" ]; then
    pg_exec -q -c "ALTER EXTENSION btree_gist SET SCHEMA public" >/dev/null
  fi
}

cmd_up() {
  need docker
  need openssl

  if docker inspect "$CONTAINER" >/dev/null 2>&1; then
    # Reutilizar solo lo propio: label de propiedad, volumen y puerto.
    require_own_container
    if docker volume inspect "$VOLUME" >/dev/null 2>&1; then
      require_own_volume
    fi
    local published
    published="$(container_host_port)"
    [ "$published" = "$HOST_PORT" ] ||
      die "el contenedor '$CONTAINER' publica el puerto '${published:-<ninguno>}' y no $HOST_PORT; ejecuta '$0 down' y '$0 up' para recrearlo"

    if [ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER")" != "true" ]; then
      docker start "$CONTAINER" >/dev/null
    fi
    wait_ready
    printf 'contenedor %s ya estaba creado; arriba en 127.0.0.1:%s/%s\n' \
      "$CONTAINER" "$HOST_PORT" "$DB_NAME"
    return 0
  fi

  ensure_state_dir

  # Contraseña nueva por arranque; nunca se imprime ni se pasa por argv.
  umask 077
  {
    printf 'POSTGRES_USER=%s\n' "$DB_USER"
    printf 'POSTGRES_PASSWORD=%s\n' "$(openssl rand -hex 24)"
    printf 'POSTGRES_DB=%s\n' "$DB_NAME"
  } >"$PG_ENV_FILE"
  chmod 600 "$PG_ENV_FILE"

  if docker volume inspect "$VOLUME" >/dev/null 2>&1; then
    require_own_volume
  else
    docker volume create \
      --label "$KIND_LABEL=ephemeral" \
      --label "$OWNER_LABEL=$OWNER_ID" \
      "$VOLUME" >/dev/null ||
      die "no se pudo crear el volumen '$VOLUME'; se conserva $STATE_DIR"
  fi

  docker run -d \
    --name "$CONTAINER" \
    --label "$KIND_LABEL=ephemeral" \
    --label "$OWNER_LABEL=$OWNER_ID" \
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
    -c jit=off >/dev/null ||
    die "docker run falló; se conserva $STATE_DIR con las credenciales"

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
  ensure_shared_extension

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
  local recorded
  recorded="$(sed -n 's/^CU_SUITE_SCHEMA=//p' "$env_file" | head -n 1)"
  [ "$recorded" = "$(suite_schema "$suite")" ] ||
    die "el esquema registrado para '$suite' no coincide con 'cu_$suite'; vuelve a crear la suite"

  # shellcheck disable=SC1090
  set -a; . "$env_file"; set +a
  export TEST_DATABASE_URL
  # En este entorno el único destino válido es la suite; nunca se hereda un
  # DATABASE_URL externo.
  export DATABASE_URL="$TEST_DATABASE_URL"

  cd "$REPO_ROOT"
  # Un solo worker: serializa suites que comparten contenedor y bloquea
  # `reset`/`down` mientras corre. El lock vive en este shell (el comando es un
  # hijo, así que el fd no depende de la herencia a través de exec).
  lock_acquire block
  "$@"
}

cmd_psql() {
  local suite="${1:-}"
  [ -n "$suite" ] || die "uso: $0 psql <suite>"
  load_pg_env
  local schema
  schema="$(suite_schema "$suite")"
  local tty=()
  if [ -t 0 ] && [ -t 1 ]; then tty=(-it); fi
  export PGPASSWORD="$POSTGRES_PASSWORD"
  exec docker exec "${tty[@]}" -e PGPASSWORD -e PGOPTIONS="-c search_path=$schema" \
    "$CONTAINER" psql -U "$DB_USER" -d "$DB_NAME"
}

cmd_reset() {
  local suite="${1:-}"
  [ -n "$suite" ] || die "uso: $0 reset <suite>"
  load_pg_env
  local env_file schema recorded
  env_file="$(suite_env_file "$suite")"
  # Solo suites registradas por este checkout: un esquema `cu_*` suelto puede
  # ser de otro entorno y no se toca.
  [ -f "$env_file" ] ||
    die "la suite '$suite' no está registrada en este entorno; ejecuta '$0 suite $suite' antes de reiniciarla"
  schema="$(suite_schema "$suite")"
  recorded="$(sed -n 's/^CU_SUITE_SCHEMA=//p' "$env_file" | head -n 1)"
  [ "$recorded" = "$schema" ] ||
    die "el esquema registrado para '$suite' ('${recorded:-<vacío>}') no es '$schema'; no reinicio nada"
  case "$recorded" in
    public|information_schema|pg_*) die "esquema reservado '$recorded'; no reinicio nada" ;;
  esac

  # Mismo lock que `run`: no se reinicia un esquema con una suite en marcha.
  lock_acquire "$LOCK_TIMEOUT"
  # La extensión compartida vive en `public`: si una versión anterior la dejó
  # dentro de este esquema, se saca antes del DROP para no arrastrar las
  # constraints de las otras suites por CASCADE.
  ensure_shared_extension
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
  local owner
  owner="$(container_owner)"
  if [ "$owner" = "$OWNER_ID" ]; then
    printf 'propiedad: de este checkout (%s)\n' "$OWNER_ID"
  else
    printf 'propiedad: AJENA (%s=%s); el script no la reutilizará\n' "$OWNER_LABEL" "${owner:-<ausente>}"
    return 1
  fi
  docker exec "$CONTAINER" pg_isready -U "$DB_USER" -d "$DB_NAME" || true
}

# Elimina solo los ficheros que crea este script dentro del estado; `down`
# nunca hace `rm -rf` del directorio, así que conserva notas, resultados u
# otros artefactos ajenos que el usuario haya dejado ahí.
remove_own_state_files() {
  local file
  for file in "$PG_ENV_FILE" "$OWNER_MARKER" "$STATE_DIR/bench-results.json"; do
    if [ -e "$file" ] || [ -L "$file" ]; then rm -f -- "$file"; fi
  done
  for file in "$STATE_DIR"/suite-*.env; do
    if [ -e "$file" ]; then rm -f -- "$file"; fi
  done
  case "$LOCK_FILE" in
    "$STATE_DIR"/*)
      if [ -e "$LOCK_FILE" ] || [ -L "$LOCK_FILE" ]; then rm -f -- "$LOCK_FILE"; fi
      ;;
  esac
}

cmd_down() {
  need docker
  local removed=""

  if [ -d "$STATE_DIR" ]; then
    require_own_state_dir
    lock_acquire "$LOCK_TIMEOUT"
  fi

  if docker inspect "$CONTAINER" >/dev/null 2>&1; then
    require_own_container
    docker rm -f "$CONTAINER" >/dev/null ||
      die "no se pudo eliminar el contenedor '$CONTAINER'; se conserva '$STATE_DIR' con las credenciales"
    removed="${removed}${removed:+, }contenedor=$CONTAINER"
  fi

  if docker volume inspect "$VOLUME" >/dev/null 2>&1; then
    require_own_volume
    docker volume rm "$VOLUME" >/dev/null ||
      die "no se pudo eliminar el volumen '$VOLUME'; se conserva '$STATE_DIR' con las credenciales"
    removed="${removed}${removed:+, }volumen=$VOLUME"
  fi

  # Solo se borra el estado cuando los recursos de Docker ya no existen: si
  # algo falló arriba, este shell ya salió y las credenciales siguen ahí.
  if [ -d "$STATE_DIR" ]; then
    require_own_state_dir
    [ "$STATE_DIR" != "/" ] && [ -n "$STATE_DIR" ] ||
      die "ruta de estado inválida: '$STATE_DIR'; no borro nada"
    remove_own_state_files
    if rmdir -- "$STATE_DIR" 2>/dev/null; then
      removed="${removed}${removed:+, }estado=$STATE_DIR"
    else
      printf 'aviso: %s conserva archivos que no creó este script; revísalos y elimínalo a mano\n' \
        "$STATE_DIR" >&2
    fi
  fi

  printf 'recursos eliminados: %s\n' "${removed:-ninguno}"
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
    sed -n '2,45p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
    exit 2
    ;;
esac
