#!/usr/bin/env bash
# Verifica el contrato del workflow: lock único, SSH única, rollback bajo lock
# y ejecución real del bloque remoto con comandos simulados.
set -euo pipefail
cd "$(dirname "$0")/../.."
workflow=.github/workflows/deploy-dev.yml
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
real_cp=$(command -v cp)
real_sleep=$(command -v sleep)

python3 - "$workflow" "$tmp" <<'PY'
import pathlib
import sys

workflow = pathlib.Path(sys.argv[1]).read_text(encoding='utf-8')
out = pathlib.Path(sys.argv[2])
step_marker = '''      - name: Construir, desplegar, comprobar salud y revertir en la misma sesión
'''
start = workflow.index(step_marker)
end = workflow.find('\n      - name:', start + len(step_marker))
step = workflow[start:] if end < 0 else workflow[start:end]
assert step.count('ssh -i ') == 1, 'la sesión de trabajo debe ser una única SSH'
assert 'Comprobar salud' not in workflow
assert 'Revertir si fallo el despliegue' not in workflow
assert 'sync_remote' not in step
start_heredoc = step.index("cat <<'REMOTE'\n") + len("cat <<'REMOTE'\n")
end_heredoc = step.index("          REMOTE\n", start_heredoc)
remote = step[start_heredoc:end_heredoc]
remote_lines = [line[10:] if line.startswith('          ') else line for line in remote.splitlines()]
remote_text = '\n'.join(remote_lines) + '\n'
out.joinpath('remote.sh').write_text(remote_text, encoding='utf-8')
lock = remote_text.index('exec 9>>.deploy-dev.lock\nflock -w 900 9\n')
for mutation in ('rm -rf api.new', 'rsync -a --delete', 'docker compose build node',
                 'dev_recovery.py prepare', 'dev_recovery.py guard',
                 'db:deploy', 'health_check', 'rollback'):
    assert remote_text.index(mutation) > lock, f'{mutation} ocurre antes del lock'
assert remote_text.count('trap on_exit EXIT') == 1
assert 'flock -u' not in remote_text
final_health = remote_text.index('if ! health_check; then')
assert remote_text.count('if ! health_check; then') == 1
assert final_health > remote_text.index('docker compose up -d node')
assert 'shift-recovery-pair.sh "$restore"' in remote_text
assert 'SHIFT_RECOVERY_TARGET_IMAGE="$target_image"' in remote_text
PY
bash -n "$tmp/remote.sh"

fakebin="$tmp/fakebin"
mkdir -p "$fakebin"

cat > "$fakebin/lock-state" <<'SH'
#!/usr/bin/env bash
if [ -z "${DEPLOY_DIR:-}" ]; then
  echo free
  exit 0
fi
if flock -n "$DEPLOY_DIR/.deploy-dev.lock" true 2>/dev/null; then
  echo free
else
  echo held
fi
SH

cat > "$fakebin/start-lock-waiter" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
marker="${EVENT_LOG:?}.waiter-started"
if [ -f "$marker" ]; then
  exit 0
fi
: > "$marker"
(
  exec 9>&-
  exec 8>>"${DEPLOY_DIR:?}/.deploy-dev.lock"
  flock -w 10 8
  echo "waiter-after-exit|lock=free" >> "$EVENT_LOG"
) </dev/null >/dev/null 2>&1 &
SH

cat > "$fakebin/docker" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
echo "docker:$*|lock=$(lock-state)|stdin=$(readlink /proc/self/fd/0 2>/dev/null || echo ?)" >> "$EVENT_LOG"
case "${1:-}" in
  inspect)
    fmt=${3:-}
    case "$fmt" in
      *'State.Health.Status'*) echo healthy ;;
      *'.Image'*) echo "${FAKE_CANDIDATE:?}" ;;
      *) echo "inspect inesperado: $*" >&2; exit 2 ;;
    esac
    ;;
  image)
    [ "${2:-}" = inspect ] || { echo "image inesperado: $*" >&2; exit 2; }
    echo "${FAKE_CANDIDATE:?}"
    ;;
  compose)
    sub=${2:-}
    case "$sub" in
      ps)
        if [[ "$*" == *" -a "* ]]; then
          :
        else
          echo cidnode
        fi
        ;;
      up|build)
        :
        ;;
      run)
        if [ "${FAKE_FAIL_DBDEPLOY:-0}" = 1 ] && [[ "$*" == *"db:deploy"* ]]; then
          echo 'db:deploy fallo simulado' >&2
          exit 1
        fi
        ;;
      *)
        echo "compose inesperado: $*" >&2
        exit 2
        ;;
    esac
    ;;
  run)
    :
    ;;
  *)
    echo "docker inesperado: $*" >&2
    exit 2
    ;;
esac
SH

cat > "$fakebin/curl" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
count=0
if [ -f "${EVENT_LOG:?}.curl-count" ]; then
  count=$(cat "${EVENT_LOG}.curl-count")
fi
count=$((count + 1))
printf '%s' "$count" > "${EVENT_LOG}.curl-count"
echo "curl:$*|lock=$(lock-state)|n=$count" >> "$EVENT_LOG"
if [ "${FAKE_CURL_FAIL_CALLS:-0}" -ge "$count" ]; then
  exit 22
fi
printf '{"status":"ok"}\n'
SH

cat > "$fakebin/python3" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
stdin_link=$(readlink /proc/self/fd/0 2>/dev/null || echo desconocido)
echo "python:$*|lock=$(lock-state)|stdin=$stdin_link" >> "$EVENT_LOG"
start-lock-waiter
sub=${2:-}
case "$sub" in
  prepare)
    if [ "${FAKE_PREPARE_FAIL:-0}" = 1 ]; then
      echo 'prepare fallo simulado' >&2
      exit 1
    fi
    printf 'MODE=pair\nSCHEMA_CHANGED=%s\nTARGET_SCHEMA=%s\nSOURCE_SCHEMA=%s\nRESERVE_API=%s\nREHEARSAL=passed\n' \
      "${FAKE_SCHEMA_CHANGED:-1}" "${FAKE_TARGET_SCHEMA:-x}" "${FAKE_SOURCE_SCHEMA:-y}" "${FAKE_RESERVE_API:-z}" > "$DEPLOY_DIR/.shift-recovery-plan"
    ;;
  guard)
    if [ "${FAKE_GUARD_FAIL:-0}" = 1 ]; then
      echo 'guard fallo simulado' >&2
      exit 1
    fi
    ;;
  *)
    echo "python inesperado: $*" >&2
    exit 2
    ;;
esac
SH

cat > "$fakebin/rsync" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
echo "rsync:$*|lock=$(lock-state)" >> "$EVENT_LOG"
SH

cat > "$fakebin/tar" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
echo "tar:$*|lock=$(lock-state)" >> "$EVENT_LOG"
SH

cat > "$fakebin/sleep" <<'SH'
#!/usr/bin/env bash
exit 0
SH

cat > "$fakebin/cp" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
if [ "${FAKE_CP_MANIFEST_FAIL:-0}" = 1 ]; then
  for arg in "$@"; do
    case "$arg" in
      .deploy-pre-*)
        echo "cp: backup manifest fallo simulado" >&2
        echo "cp-fail-manifest|lock=$(lock-state)" >> "$EVENT_LOG"
        start-lock-waiter
        exit 1
        ;;
    esac
  done
fi
exec "${REAL_CP:?}" "$@"
SH

chmod +x "$fakebin"/*

manifest_initial="sha256:$(printf '1%.0s' {1..64}) sha256:$(printf '3%.0s' {1..64}) $(printf 'a%.0s' {1..64})"
candidate_image="sha256:$(printf '2%.0s' {1..64})"

prepare_remote_case() {
  local caso=$1
  local deploy="$tmp/$caso/deploy"
  mkdir -p "$deploy/api/scripts/ops" "$deploy/api/scripts/ci"
  printf 'services: {}\n' > "$deploy/docker-compose.yml"
  printf 'X=1\n' > "$deploy/.env"
  : > "$deploy/api/scripts/ci/check-password-reader.cjs"
  cat > "$deploy/api/scripts/ops/shift-recovery-pair.sh" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
echo "restore:$*|lock=$(lock-state)|stdin=$(readlink /proc/self/fd/0 2>/dev/null || echo ?)|target=${SHIFT_RECOVERY_TARGET_IMAGE:-}" >> "$EVENT_LOG"
echo "restore-stub-ok"
STUB
  chmod +x "$deploy/api/scripts/ops/shift-recovery-pair.sh"
  printf '%s\n' "$manifest_initial" > "$deploy/.shift-recovery-pair"
  chmod 600 "$deploy/.shift-recovery-pair"
}

run_remote_block() {
  local caso=$1
  shift
  local base="$tmp/$caso"
  local deploy="$base/deploy"
  local out="$base/output.log"
  local log="$base/events.log"
  : > "$out"
  : > "$log"
  rm -f "$log.curl-count" "$log.waiter-started"
  (
    export PATH="$fakebin:$PATH"
    export DEPLOY_DIR="$deploy"
    export EVENT_LOG="$log"
    export FAKE_CANDIDATE="$candidate_image"
    export REAL_CP="$real_cp"
    for assignment in "$@"; do
      export "$assignment"
    done
    status=0
    {
      printf '%s\n' 'http://health.test/health'
      cat "$tmp/remote.sh"
    } | bash -c 'IFS= read -r HEALTH_URL; export HEALTH_URL; exec bash -s -- "$@"' -- \
        "$deploy" 'testsha' "run-$caso" 'pair' >"$out" 2>&1 || status=$?
    if [ -f "$log.waiter-started" ]; then
      for _ in $(seq 1 200); do
        grep -q '^waiter-after-exit|' "$log" 2>/dev/null && break
        "$real_sleep" 0.05
      done
    fi
    exit "$status"
  )
}

line_of() {
  local pattern=$1
  local file=$2
  local line
  line=$(grep -n -m1 -E -- "$pattern" "$file" | cut -d: -f1)
  test -n "$line"
  printf '%s\n' "$line"
}

assert_all_locks_held() {
  local log=$1
  if grep -v '^waiter-after-exit|lock=free$' "$log" | grep -q 'lock=free'; then
    echo "lock liberado antes de terminar el bloque remoto" >&2
    cat "$log" >&2
    exit 1
  fi
  test "$(tail -n1 "$log")" = 'waiter-after-exit|lock=free'
}

# Éxito: la salud final se ejecuta bajo el lock y el proceso solo lo suelta al salir.
prepare_remote_case success
rc=0
run_remote_block success || rc=$?
test "$rc" -eq 0
out="$tmp/success/output.log"
log="$tmp/success/events.log"
grep -Fq 'API verificada testsha' "$out"
p=$(line_of '^python:.* prepare .*\|lock=held\|stdin=/dev/null$' "$log")
g=$(line_of '^python:.* guard .*\|lock=held\|stdin=/dev/null$' "$log")
d=$(line_of '^docker:compose run .*db:deploy.*\|lock=held' "$log")
u=$(line_of '^docker:compose up -d node\|lock=held' "$log")
n=$(line_of '^docker:compose ps -q node\|lock=held' "$log")
h=$(line_of '^curl:.*health\.test/health\|lock=held\|n=1$' "$log")
test "$p" -lt "$g"
test "$g" -lt "$d"
test "$d" -lt "$u"
test "$u" -lt "$n"
test "$n" -lt "$h"
assert_all_locks_held "$log"

# Fallo de salud final: el trap ejecuta rollback, restaura y comprueba salud bajo el lock.
prepare_remote_case rollback
rc=0
run_remote_block rollback FAKE_CURL_FAIL_CALLS=30 || rc=$?
test "$rc" -ne 0
out="$tmp/rollback/output.log"
log="$tmp/rollback/events.log"
grep -Fq 'Restauración completada' "$out"
test "$(grep -c '^curl:' "$log")" -eq 31
r=$(line_of '^restore:restore\|lock=held\|stdin=/dev/null\|target='"$candidate_image"'$' "$log")
u=$(line_of '^docker:compose up -d node\|lock=held' "$log")
h30=$(line_of '^curl:.*\|lock=held\|n=30$' "$log")
h31=$(line_of '^curl:.*\|lock=held\|n=31$' "$log")
test "$u" -lt "$h30"
test "$h30" -lt "$r"
test "$r" -lt "$h31"
test "$(cat "$tmp/rollback/deploy/.shift-recovery-pair")" = "$manifest_initial"
assert_all_locks_held "$log"

# Fallo antes de migrar: el trap restaura el manifiesto previo.
prepare_remote_case restore-manifest
rc=0
run_remote_block restore-manifest FAKE_PREPARE_FAIL=1 || rc=$?
test "$rc" -ne 0
out="$tmp/restore-manifest/output.log"
log="$tmp/restore-manifest/events.log"
grep -Fq 'Manifiesto previo restaurado tras fallo antes de migrar.' "$out"
test "$(cat "$tmp/restore-manifest/deploy/.shift-recovery-pair")" = "$manifest_initial"
test -z "$(find "$tmp/restore-manifest/deploy" -maxdepth 1 -name '.deploy-pre-*' -print -quit)"
assert_all_locks_held "$log"

# Fallo de la copia previa: no se borra el manifiesto original ni queda copia parcial.
prepare_remote_case cp-fail
rc=0
run_remote_block cp-fail FAKE_CP_MANIFEST_FAIL=1 || rc=$?
test "$rc" -ne 0
out="$tmp/cp-fail/output.log"
log="$tmp/cp-fail/events.log"
grep -Fq 'No se pudo respaldar el manifiesto previo' "$out"
test "$(cat "$tmp/cp-fail/deploy/.shift-recovery-pair")" = "$manifest_initial"
test -z "$(find "$tmp/cp-fail/deploy" -maxdepth 1 -name '.deploy-pre-*' -print -quit)"
grep -Eq '^cp-fail-manifest\|lock=held$' "$log"
assert_all_locks_held "$log"

# El mismo patrón flock serializa dos cambios que comparten DEPLOY_PATH.
lockdir="$tmp/lock"
mkdir "$lockdir"
trace="$tmp/trace"
: > "$trace"
(
  cd "$lockdir"
  exec 9>>.deploy-dev.lock
  flock -w 10 9
  printf 'first-start\n' >> "$trace"
  sleep 1
  printf 'first-end\n' >> "$trace"
) &
first=$!
for _ in $(seq 1 200); do
  grep -qx 'first-start' "$trace" 2>/dev/null && break
  sleep 0.05
done
grep -qx 'first-start' "$trace"
(
  cd "$lockdir"
  exec 9>>.deploy-dev.lock
  flock -w 10 9
  printf 'second-start\n' >> "$trace"
  printf 'second-end\n' >> "$trace"
) &
second=$!
wait "$first" "$second"
mapfile -t trace_lines < "$trace"
test "${trace_lines[0]}" = first-start
test "${trace_lines[1]}" = first-end
test "${trace_lines[2]}" = second-start
test "${trace_lines[3]}" = second-end
test -f "$lockdir/.deploy-dev.lock"
echo 'Workflow de recuperación DEV: lock, SSH única, bloque remoto y rollback ok'
