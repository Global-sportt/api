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
  local mode=$1
  shift
  "$@" config --format json | python3 -c '
import hashlib, json, sys
config = json.load(sys.stdin)
site = config["services"]["site"]
# La imagen debe cambiar. El resto del contrato de ejecución se conserva.
site.pop("image", None)
if sys.argv[1] == "runtime":
    site.pop("ports", None)
print(hashlib.sha256(json.dumps(site, sort_keys=True).encode()).hexdigest())
' "$mode"
}

# Comparar la configuración sin enviar secretos a argumentos, archivos ni registros.
node_contract() {
  "$@" config --format json | python3 -c '
import hashlib, json, sys
node = json.load(sys.stdin)["services"]["node"]
env = node.get("environment") or {}
url = env.get("DATABASE_URL")
if not url or not url.strip():
    sys.exit("Falta DATABASE_URL en el servicio node de Compose.")
# La recuperación sustituye únicamente la imagen y el proceso de arranque.
for field in ("image", "entrypoint", "command"):
    node.pop(field, None)
print(hashlib.sha256(json.dumps(node, sort_keys=True).encode()).hexdigest())
'
}

verify_node_contract() {
  local candidate_contract
  candidate_contract=$(node_contract "$@")
  if [[ $candidate_contract != "$active_node_contract" ]]; then
    echo "La recuperación cambiaría la configuración de node. Revisa DATABASE_URL y los overrides de Compose." >&2
    return 1
  fi
}

validate_site() {
  local mode=$1 active explicit project running
  active=$(docker compose ps --all -q site)
  explicit=$("${base[@]}" ps --all -q site)
  if [[ -z $active || $active =~ [[:space:]] || $active != "$explicit" ]]; then
    echo 'Se necesita un único contenedor site del proyecto de recuperación.' >&2
    return 1
  fi
  active_node_contract=$(node_contract docker compose)
  verify_node_contract "${base[@]}"
  current_contract=$(site_contract full docker compose)
  base_contract=$(site_contract full "${base[@]}")
  [[ $current_contract == "$base_contract" ]]
  project=$("${base[@]}" config --format json | python3 -c 'import json,sys; print(json.load(sys.stdin)["name"])')
  running=$(docker inspect -f '{{.State.Running}}' "$active")
  [[ $mode == restore || $running == true ]]
  # Un contenedor parado pierde NetworkSettings.Ports. Guardar la publicación
  # efectiva antes de detenerlo para poder repetir una recuperación interrumpida.
  site_routes=$(docker inspect "$active" | python3 -c '
import json, os, sys, tempfile
project, contract, mode = sys.argv[1:]
container, = json.load(sys.stdin)
labels = container["Config"]["Labels"]
if labels.get("com.docker.compose.project") != project or labels.get("com.docker.compose.service") != "site":
    sys.exit("El contenedor no pertenece al portal esperado")
network = container["NetworkSettings"]
networks = sorted(network["Networks"])
path = ".shift-site-routes"
if container["State"]["Running"]:
    ports = sorted((key, item["HostIp"], item["HostPort"])
                   for key, bindings in (network["Ports"] or {}).items()
                   for item in bindings or [])
    if container["HostConfig"]["PortBindings"] and not ports:
        sys.exit("El portal no publicó sus puertos")
    state = dict(project=project, contract=contract, networks=networks, ports=ports)
    if mode != "verify":
        with tempfile.NamedTemporaryFile(mode="w", dir=".", delete=False) as f:
            json.dump(state, f)
        os.replace(f.name, path)
else:
    if mode != "restore":
        sys.exit("El portal debe estar activo")
    with open(path) as f:
        state = json.load(f)
    if (state["project"], state["contract"], state["networks"]) != (project, contract, networks):
        sys.exit("La configuración guardada no corresponde al portal detenido")
print(json.dumps([state["networks"], state["ports"]]))
' "$project" "$current_contract" "$mode")
}

pin_site_ports() {
  python3 -c '
import json, sys
_, ports = json.load(sys.stdin)
bindings = []
for key, host, published in ports:
    target, protocol = key.split("/")
    bindings.append(dict(target=int(target), protocol=protocol, host_ip=host, published=published))
if bindings:
    print("    ports: !override " + json.dumps(bindings))
' <<< "$site_routes"
}

case "$command" in
  check)
    validate_site check
    candidate=$(image_id "${2:?Falta la imagen candidata}")
    candidate_schema=$(schema_id "$candidate")
    if [[ $candidate_schema != "$schema" || $candidate == "$api" ]]; then
      echo 'Se necesita otra imagen de recuperación probada con el mismo esquema.' >&2
      exit 1
    fi
    ;;
  restore)
    validate_site restore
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
    pin_site_ports >> "$override"
    verify_node_contract "${compose[@]}"
    original_contract=$(site_contract runtime "${base[@]}")
    restored_contract=$(site_contract runtime "${compose[@]}")
    [[ $original_contract == "$restored_contract" ]]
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
    validate_site verify
    [[ $previous_routes == "$site_routes" ]]
    ;;
  *) echo "Operación desconocida: $command" >&2; exit 1 ;;
esac
