#!/usr/bin/env bash
# Desde DEPLOY_PATH, con el portal y la API ya probados en un ensayo aislado.
set -euo pipefail
umask 077
manifest=.shift-recovery-pair
command=${1:?Uso: pin API PORTAL | check API | restore}
image_id() {
  docker image inspect --format '{{.Id}}' "$1"
}

# Usar las migraciones de la imagen, no el árbol mutable del servidor.
schema_id() {
  docker run --rm --network none --entrypoint sh "$1" -ec '
    cd /app/prisma
    test -s migrations/20261217200000_shift_cash_history/migration.sql
    sha256sum schema.prisma migrations/*/migration.sql
  ' </dev/null | sha256sum | cut -d' ' -f1
}

if [[ $command == pin ]]; then
  api=$(image_id "${2:?Falta la imagen de API validada}")
  site=$(image_id "${3:?Falta la imagen del portal validado}")
  [[ $api != "$site" ]]
  schema=$(schema_id "$api")
  docker tag "$api" "shift-recovery-api:${api#sha256:}"
  docker tag "$site" "shift-recovery-site:${site#sha256:}"
  tmp=$(mktemp "$manifest.XXXXXX")
  printf '%s %s %s\n' "$api" "$site" "$schema" > "$tmp"
  mv "$tmp" "$manifest"
  exit 0
fi

if [[ ! -s $manifest ]]; then
  echo 'Falta la pareja de recuperación de caja. Consulta docs/despliegue-caja-turnos.md.' >&2
  exit 1
fi
read -r api site schema < "$manifest"
[[ $api =~ ^sha256:[a-f0-9]{64}$ && $site =~ ^sha256:[a-f0-9]{64}$ && $schema =~ ^[a-f0-9]{64}$ ]]
api_tag="shift-recovery-api:${api#sha256:}"
site_tag="shift-recovery-site:${site#sha256:}"
[[ $(image_id "$api_tag") == "$api" && $(image_id "$site_tag") == "$site" ]]
actual=$(schema_id "$api")
[[ $actual == "$schema" ]]

case "$command" in
  check)
    candidate=$(image_id "${2:?Falta la imagen candidata}")
    candidate_schema=$(schema_id "$candidate")
    if [[ $candidate_schema != "$schema" || $candidate == "$api" ]]; then
      echo 'Se necesita otra imagen de recuperación probada con el mismo esquema.' >&2
      exit 1
    fi
    ;;
  restore)
    # No cambiar DATABASE_URL ni ejecutar migrate deploy durante la recuperación.
    override=$(mktemp .shift-override.XXXXXX)
    trap 'rm -f "$override"' EXIT
    cat > "$override" <<YAML
services:
  node:
    image: $api_tag
    entrypoint: ["node", "dist/main.js"]
    command: []
  site:
    image: $site_tag
YAML
    compose=(docker compose -f docker-compose.yml -f "$override")
    "${compose[@]}" run -T --no-deps --rm --pull never --entrypoint /app/node_modules/.bin/prisma node migrate status </dev/null
    "${compose[@]}" up -d --no-deps --no-build --pull never --force-recreate node site
    for service in node site; do
      container=$("${compose[@]}" ps -q "$service")
      expected=$api
      if [[ $service == site ]]; then expected=$site; fi
      [[ $(docker inspect -f '{{.Image}}' "$container") == "$expected" ]]
    done
    ;;
  *) echo "Operación desconocida: $command" >&2; exit 1 ;;
esac
