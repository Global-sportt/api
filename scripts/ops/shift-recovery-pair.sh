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
    grep -q AUTHZ_SHIFT_GRANTS_VERIFIED /app/scripts/authz-reconcile.ts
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

# No crear un site paralelo si el host usa otro proyecto o un override distinto.
base=(docker compose -f docker-compose.yml)
site_contract() {
  "$@" config --format json | python3 -c '
import hashlib, json, sys
config = json.load(sys.stdin)
site = config["services"]["site"]
# La imagen debe cambiar. El resto del contrato de ejecución se conserva.
site.pop("image", None)
print(hashlib.sha256(json.dumps(site, sort_keys=True).encode()).hexdigest())
'
}

validate_active_site() {
  local active explicit
  active=$(docker compose ps -q site)
  explicit=$("${base[@]}" ps -q site)
  if [[ -z $active || $active =~ [[:space:]] || $active != "$explicit" ]]; then
    echo 'No hay un único portal site activo en el proyecto de recuperación.' >&2
    return 1
  fi
  [[ $(docker inspect -f '{{.State.Running}}' "$active") == true ]]
  site_routes=$(docker inspect -f '{{json .HostConfig.PortBindings}} {{range $name, $net := .NetworkSettings.Networks}}{{$name}} {{end}}' "$active")
  current_contract=$(site_contract docker compose)
  base_contract=$(site_contract "${base[@]}")
  [[ $current_contract == "$base_contract" ]]
}

case "$command" in
  check)
    validate_active_site
    candidate=$(image_id "${2:?Falta la imagen candidata}")
    candidate_schema=$(schema_id "$candidate")
    if [[ $candidate_schema != "$schema" || $candidate == "$api" ]]; then
      echo 'Se necesita otra imagen de recuperación probada con el mismo esquema.' >&2
      exit 1
    fi
    ;;
  restore)
    validate_active_site
    previous_routes=$site_routes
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
    restored_contract=$(site_contract "${compose[@]}")
    [[ $current_contract == "$restored_contract" ]]
    "${compose[@]}" run -T --no-deps --rm --pull never --entrypoint /app/node_modules/.bin/prisma node migrate status </dev/null
    # Un fallo entre sedes puede haber confirmado solo parte de los permisos.
    run_npm=("${compose[@]}" run -T --no-deps --rm --pull never --entrypoint npm node run)
    "${run_npm[@]}" authz:reconcile </dev/null
    # Una imagen antigua podría verificar únicamente el catálogo.
    "${run_npm[@]}" authz:check </dev/null |
      grep -Fx 'AUTHZ_SHIFT_GRANTS_VERIFIED'

    "${compose[@]}" up -d --no-deps --no-build --pull never --force-recreate node site
    for service in node site; do
      container=$("${compose[@]}" ps -q "$service")
      expected=$api
      if [[ $service == site ]]; then expected=$site; fi
      [[ $(docker inspect -f '{{.Image}}' "$container") == "$expected" ]]
    done
    validate_active_site
    [[ $previous_routes == "$site_routes" ]]
    ;;
  *) echo "Operación desconocida: $command" >&2; exit 1 ;;
esac
