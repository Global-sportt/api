#!/usr/bin/env bash
# Desde DEPLOY_PATH, con el portal y la API ya probados en un ensayo aislado.
set -euo pipefail
umask 077
manifest=.shift-recovery-pair
mode=pair
command=${1:?Uso: pin API PORTAL | check API | restore | pin-api API | check-api API | restore-api | check-reader API | schema-id API}
api_only=false
case "$command" in
  pin-api|check-api|restore-api)
    api_only=true
    mode=api
    command=${command%-api}
    manifest=.shift-recovery-api
    ;;
esac
image_id() {
  docker image inspect --format '{{.Id}}' "$1"
}

# Probar el lector del ID exacto incluso si el manifiesto se creó antes
# de introducir el formato exact$. El proceso no recibe red ni credenciales.
verify_reader() {
  local reader
  reader=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../ci" && pwd)/check-password-reader.cjs
  if [[ ! $1 =~ ^sha256:[a-f0-9]{64}$ || ! -s $reader ]] ||
     ! docker run --rm --network none --pull never -i --entrypoint node "$1" - < "$reader" >&2; then
    echo 'Lector de contraseñas incompatible o sin verificar. Mantén el tráfico detenido.' >&2
    return 1
  fi
}

# El contrato manual de caja anterior usa otro esquema y no admite pin.
# Devuelve únicamente el ID de imagen verificado para fijarlo en ese flujo.
if [[ $command == check-reader ]]; then
  api=$(image_id "${2:?Falta la imagen de API}")
  verify_reader "$api"
  printf '%s\n' "$api"
  exit 0
fi

# Usar las migraciones de la imagen, no el árbol mutable del servidor.
schema_id() {
  docker run --rm --network none --entrypoint sh "$1" -ec '
    cd /app/prisma
    test -s migrations/20261217200000_shift_cash_history/migration.sql
    test -s migrations/20261225193000_widen_cash_balances/migration.sql
    grep -q expectedCashWide schema.prisma
    grep -q cashDifferenceWide schema.prisma
    grep -q AUTHZ_SHIFT_GRANTS_VERIFIED /app/scripts/authz-reconcile.ts
    sha256sum schema.prisma migrations/*/migration.sql
  ' </dev/null | sha256sum | cut -d' ' -f1
}

if [[ $command == schema-id ]]; then
  schema_id "${2:?Falta la imagen de API}"
  exit 0
fi

evidence_dir=.shift-recovery-evidence
evidence_file() {
  printf '%s/%s-%s-%s.json' "$evidence_dir" "$1" "${2#sha256:}" "$3"
}

# Una reserva con el mismo hash de esquema que el objetivo no necesita
# evidencia. Si reutiliza la API estable anterior sobre un esquema expandido,
# el ensayo aislado debió dejar evidencia ligada a los IDs y a los hashes.
verify_evidence() {
  local api=$1 target=$2 session_mode=$3 actual=$4 file
  file=$(evidence_file "$session_mode" "$api" "$target")
  if [[ ! -s $file ]]; then
    echo 'Falta la evidencia del ensayo aislado para la reserva reutilizada.' >&2
    return 1
  fi
  python3 - "$file" "$api" "$target" "$session_mode" "$actual" <<'PY'
import json
import re
import sys

path, api, target, mode, source = sys.argv[1:]
try:
    with open(path, encoding='utf-8') as handle:
        data = json.load(handle)
except (OSError, ValueError):
    raise SystemExit('La evidencia del ensayo aislado no es válida.')

expected = {
    'mode': mode,
    'reserve_api': api,
    'source_schema': source,
    'target_schema': target,
    'reviewed_from': source,
    'reviewed_to': target,
    'rehearsal': 'passed',
}
for key, value in expected.items():
    if data.get(key) != value:
        raise SystemExit('La evidencia del ensayo no coincide en %s.' % key)
if not re.fullmatch(r'sha256:[0-9a-f]{64}', str(data.get('tested_candidate', ''))):
    raise SystemExit('La evidencia no identifica la imagen candidata ensayada.')
PY
}

verify_reserve_schema() {
  local api=$1 target=$2 actual
  actual=$(schema_id "$api")
  if [[ $actual != "$target" ]]; then
    verify_evidence "$api" "$target" "$mode" "$actual"
  fi
}

if [[ $command == pin ]]; then
  api=$(image_id "${2:?Falta la imagen de API validada}")
  verify_reader "$api"
  site=-
  if ! "$api_only"; then
    site=$(image_id "${3:?Falta la imagen del portal validado}")
    [[ $api != "$site" ]]
  fi
  reserve_schema=$(schema_id "$api")
  schema=${SHIFT_RECOVERY_TARGET_SCHEMA:-$reserve_schema}
  [[ $schema =~ ^[0-9a-f]{64}$ ]]
  if [[ $reserve_schema != "$schema" ]]; then
    verify_evidence "$api" "$schema" "$mode" "$reserve_schema"
  fi
  if ! "$api_only"; then
    docker tag "$site" "shift-recovery-site:${site#sha256:}"
  fi
  docker tag "$api" "shift-recovery-api:${api#sha256:}"
  tmp=$(mktemp "$manifest.XXXXXX")
  printf '%s %s %s\n' "$api" "$site" "$schema" > "$tmp"
  mv "$tmp" "$manifest"
  exit 0
fi

if [[ ! -s $manifest ]]; then
  echo "Falta $manifest. Consulta docs/despliegue-caja-turnos.md." >&2
  exit 1
fi
read -r api site schema < "$manifest"
[[ $api =~ ^sha256:[a-f0-9]{64}$ && $schema =~ ^[a-f0-9]{64}$ ]]
api_tag="shift-recovery-api:${api#sha256:}"
site_tag="shift-recovery-site:${site#sha256:}"
[[ $(image_id "$api_tag") == "$api" ]]
if "$api_only"; then
  [[ $site == - ]]
else
  [[ $site =~ ^sha256:[a-f0-9]{64}$ && $(image_id "$site_tag") == "$site" ]]
fi
verify_reader "$api"
verify_reserve_schema "$api" "$schema"

# No crear un site paralelo si el host usa otro proyecto o un override distinto.
base=(docker compose -f docker-compose.yml)
# Incluir las definiciones globales utilizadas por el servicio, sin imprimir secretos.
service_contract() {
  local service=$1 mode=$2
  shift 2
  "$@" config --format json | python3 -c '
import hashlib, json, sys
name, mode = sys.argv[1:]
config = json.load(sys.stdin)
service = config["services"][name]
service.pop("image", None)
if name == "node":
    url = (service.get("environment") or {}).get("DATABASE_URL")
    if not url or not url.strip():
        sys.exit("Falta DATABASE_URL en el servicio node de Compose.")
    for field in ("entrypoint", "command"):
        service.pop(field, None)
elif mode == "runtime":
    service.pop("ports", None)
contract = {"service": service}
for kind in ("configs", "secrets", "volumes", "networks"):
    definitions = config.get(kind) or {}
    resources = {}
    for ref in service.get(kind) or []:
        if kind == "volumes" and isinstance(ref, dict) and ref.get("type") != "volume":
            continue
        source = ref.get("source") if isinstance(ref, dict) else ref
        if source:
            resources[source] = definitions.get(source)
    contract[kind] = resources
print(hashlib.sha256(json.dumps(contract, sort_keys=True).encode()).hexdigest())
' "$service" "$mode"
}

verify_node_contract() {
  local candidate_contract
  candidate_contract=$(service_contract node full "$@")
  if [[ $candidate_contract != "$active_node_contract" ]]; then
    echo "La recuperación cambiaría la configuración de node. Revisa DATABASE_URL y los overrides de Compose." >&2
    return 1
  fi
}

verify_api_only() {
  local project current portals
  project=$("${base[@]}" config --format json | python3 -c 'import json,sys; print(json.load(sys.stdin)["name"])')
  current=$(docker compose config --format json | python3 -c 'import json,sys; print(json.load(sys.stdin)["name"])')
  [[ -n $project && $project == "$current" ]]
  active_node_contract=$(service_contract node full docker compose)
  verify_node_contract "${base[@]}"
  portals=$(docker ps -q --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=site")
  if [[ -n $portals ]]; then
    echo 'Detener el portal antes de recuperar únicamente la API.' >&2
    return 1
  fi
}

validate_site() {
  local mode=$1 active explicit project result id
  local -a ids
  active=$(docker compose ps --all -q site | sort)
  explicit=$("${base[@]}" ps --all -q site | sort)
  if [[ -z $active || $active != "$explicit" ]]; then
    echo 'No coinciden los contenedores site del proyecto de recuperación.' >&2
    return 1
  fi
  active_node_contract=$(service_contract node full docker compose)
  verify_node_contract "${base[@]}"
  current_contract=$(service_contract site full docker compose)
  base_contract=$(service_contract site full "${base[@]}")
  [[ $current_contract == "$base_contract" ]]
  project=$("${base[@]}" config --format json | python3 -c 'import json,sys; print(json.load(sys.stdin)["name"])')
  mapfile -t ids <<< "$active"
  for id in "${ids[@]}"; do [[ $id =~ ^[a-f0-9]{12,64}$ ]]; done
  # Un contenedor parado pierde NetworkSettings.Ports. Guardar la publicación
  # efectiva antes de detenerlo para poder repetir una recuperación interrumpida.
  result=$(docker inspect "${ids[@]}" | python3 -c '
import json, os, sys, tempfile
project, contract, mode, target_image, expected_routes = sys.argv[1:]
containers = json.load(sys.stdin)
path = ".shift-site-routes"
for item in containers:
    labels = item["Config"]["Labels"]
    if labels.get("com.docker.compose.project") != project or labels.get("com.docker.compose.service") != "site":
        sys.exit("El contenedor no pertenece al portal esperado")
pending = "-"
if len(containers) == 1:
    container, = containers
elif mode == "restore" and len(containers) == 2:
    with open(path) as f:
        original = json.load(f).get("container_id")
    by_id = {item["Id"]: item for item in containers}
    if original not in by_id:
        sys.exit("No se pudo identificar el portal original")
    container = by_id.pop(original)
    replacement, = by_id.values()
    name = container["Name"].lstrip("/")
    labels = replacement["Config"]["Labels"]
    number = container["Config"]["Labels"].get("com.docker.compose.container-number")
    if (container["State"]["Status"] not in ("running", "exited")
        or replacement["State"]["Status"] != "created"
        or replacement["Image"] != target_image
        or replacement["Name"] != "/" + original[:12] + "_" + name
        or not number or labels.get("com.docker.compose.container-number") != number
        or labels.get("com.docker.compose.replace") not in (original, name, "site-" + number, "site_" + number)):
        sys.exit("Duplicado de site ambiguo. Se conservan ambos contenedores.")
    pending = replacement["Id"]
else:
    sys.exit("Se necesita un único portal site")
network = container["NetworkSettings"]
networks = sorted(network["Networks"])
if container["State"]["Running"]:
    ports = sorted((key, item["HostIp"], item["HostPort"])
                   for key, bindings in (network["Ports"] or {}).items()
                   for item in bindings or [])
    if container["HostConfig"]["PortBindings"] and not ports:
        sys.exit("El portal no publicó sus puertos")
    state = dict(project=project, contract=contract, networks=networks, ports=ports, container_id=container["Id"])
    if mode == "verify" and json.dumps([networks, ports]) != expected_routes:
        sys.exit("Las rutas del portal restaurado cambiaron")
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
print(pending, json.dumps([state["networks"], state["ports"]]))
' "$project" "$current_contract" "$mode" "$site" "${previous_routes:-}")
  pending_site=${result%% *}
  site_routes=${result#* }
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
    if "$api_only"; then
      verify_api_only
    else
      validate_site check
      live_site=$("${base[@]}" ps -q site)
      if [[ -z $live_site ]]; then
        echo 'El portal activo no corresponde a la imagen ensayada. Coordinar la actualización o detenerlo.' >&2
        exit 1
      fi
      live_site_image=$(docker inspect -f '{{.Image}}' "$live_site")
      if [[ $live_site_image != "$site" ]]; then
        [[ $live_site_image =~ ^sha256:[a-f0-9]{64}$ ]]
        live_site_contract=$(docker image inspect \
          --format '{{index .Config.Labels "org.global-sportt.shift-contract"}}' \
          "$live_site_image" 2>/dev/null || true)
        if [[ $live_site_contract != cash-v1 ]]; then
          echo 'El portal activo no corresponde a la imagen ensayada. Coordinar la actualización o detenerlo.' >&2
          exit 1
        fi
      fi
    fi
    candidate=$(image_id "${2:?Falta la imagen candidata}")
    verify_reader "$candidate"
    candidate_schema=$(schema_id "$candidate")
    if [[ $candidate_schema != "$schema" || $candidate == "$api" ]]; then
      echo 'Se necesita otra imagen de recuperación probada con el mismo esquema.' >&2
      exit 1
    fi
    ;;
  restore)
    services=(node)
    pending_site=-
    if "$api_only"; then
      verify_api_only
    else
      validate_site restore
      previous_routes=$site_routes
      services+=(site)
    fi
    # Localizar la imagen con el esquema objetivo para comprobar migrate status.
    # La reserva puede conservar el esquema origen (expansión revisada).
    target=${SHIFT_RECOVERY_TARGET_IMAGE:-}
    reserve_schema=$(schema_id "$api")
    if [[ -n $target ]]; then
      target=$(image_id "$target")
    elif [[ $reserve_schema == "$schema" ]]; then
      # Pareja manual: la propia reserva embebe el esquema objetivo.
      target=$api
    else
      mapfile -t target_candidates < <(
        docker compose ps -a -q node 2>/dev/null | while read -r c; do
          [ -n "$c" ] && docker inspect -f '{{.Image}}' "$c"
        done
        docker image inspect --format '{{.Id}}' n7q4d8-node:local 2>/dev/null || true
        python3 - "$manifest" "$mode" <<'PY' 2>/dev/null || true
import json
import sys
manifest, mode = sys.argv[1:]
try:
    api, _site, schema = open(manifest, encoding='utf-8').read().split()
except (OSError, ValueError):
    raise SystemExit(0)
# Si la reserva reutiliza el esquema origen, la imagen candidata ensayada
# queda registrada en la evidencia; se usa como pista local.
if not api.startswith('sha256:') or len(schema) != 64:
    raise SystemExit(0)
path = '.shift-recovery-evidence/%s-%s-%s.json' % (mode, api.split(':', 1)[1], schema)
try:
    with open(path, encoding='utf-8') as handle:
        print(json.load(handle).get('tested_candidate', ''))
except (OSError, ValueError):
    pass
PY
      )
      target=
      for candidate in "${target_candidates[@]}"; do
        [[ $candidate =~ ^sha256:[a-f0-9]{64}$ ]] || continue
        if docker image inspect "$candidate" >/dev/null 2>&1 &&
           [[ $(schema_id "$candidate") == "$schema" ]]; then
          target=$candidate
          break
        fi
      done
    fi
    if [[ ! $target =~ ^sha256:[a-f0-9]{64}$ ]]; then
      echo 'No se pudo identificar la imagen objetivo con el esquema objetivo para migrate status. Usa SHIFT_RECOVERY_TARGET_IMAGE.' >&2
      exit 1
    fi
    verify_reader "$target"
    if [[ $(schema_id "$target") != "$schema" ]]; then
      echo 'La imagen objetivo no coincide con el esquema objetivo del manifiesto.' >&2
      exit 1
    fi
    target_tag="shift-recovery-target:${target#sha256:}"
    docker tag "$target" "$target_tag"
    target_override=$(mktemp .shift-target.XXXXXX)
    # No cambiar DATABASE_URL ni ejecutar migrate deploy durante la recuperación.
    override=$(mktemp .shift-override.XXXXXX)
    trap 'rm -f "$override" "$target_override"' EXIT
    cat > "$target_override" <<YAML
services:
  node:
    image: $target_tag
YAML
    target_compose=(docker compose -f docker-compose.yml -f "$target_override")
    verify_node_contract "${target_compose[@]}"
    "${target_compose[@]}" run -T --no-deps --rm --pull never \
      --entrypoint /app/node_modules/.bin/prisma node migrate status </dev/null
    cat > "$override" <<YAML
services:
  node:
    image: $api_tag
    entrypoint: ["node", "dist/main.js"]
    command: []
YAML
    compose=(docker compose -f docker-compose.yml -f "$override")
    if ! "$api_only"; then
      printf '  site:\n    image: %s\n' "$site_tag" >> "$override"
      pin_site_ports >> "$override"
      original_contract=$(service_contract site runtime "${base[@]}")
      restored_contract=$(service_contract site runtime "${compose[@]}")
      [[ $original_contract == "$restored_contract" ]]
    fi
    verify_node_contract "${compose[@]}"
    # Un fallo entre sedes puede haber confirmado solo parte de los permisos.
    run_npm=("${compose[@]}" run -T --no-deps --rm --pull never --entrypoint npm node run)
    "${run_npm[@]}" authz:reconcile </dev/null
    # Una imagen antigua podría verificar únicamente el catálogo.
    "${run_npm[@]}" authz:check </dev/null |
      grep -Fx 'AUTHZ_SHIFT_GRANTS_VERIFIED'

    if [[ $pending_site != - ]]; then
      # Revalidar justo antes de retirar únicamente el sustituto sin iniciar.
      duplicate=$pending_site
      validate_site restore
      [[ $duplicate =~ ^[a-f0-9]{64}$ && $duplicate == "$pending_site" && $site_routes == "$previous_routes" ]]
      docker container rm "$duplicate"
    fi
    if "$api_only"; then verify_api_only; fi
    "${compose[@]}" up -d --no-deps --no-build --pull never --force-recreate "${services[@]}"
    for service in "${services[@]}"; do
      container=$("${compose[@]}" ps -q "$service")
      expected=$api
      if [[ $service == site ]]; then expected=$site; fi
      [[ $(docker inspect -f '{{.Image}}' "$container") == "$expected" ]]
    done
    if "$api_only"; then
      verify_api_only
    else
      validate_site verify
      [[ $previous_routes == "$site_routes" ]]
    fi
    ;;
  *) echo "Operación desconocida: $command" >&2; exit 1 ;;
esac
