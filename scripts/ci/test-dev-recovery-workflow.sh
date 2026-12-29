#!/usr/bin/env bash
# Verifica el contrato del workflow: lock único, SSH única y rollback bajo lock.
set -euo pipefail
cd "$(dirname "$0")/../.."
workflow=.github/workflows/deploy-dev.yml
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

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
                 'db:deploy', 'health_check', 'rollback'):
    assert remote_text.index(mutation) > lock, f'{mutation} ocurre antes del lock'
assert remote_text.index('health_check') < remote_text.index('echo "API verificada')
assert 'shift-recovery-pair.sh "$restore"' in remote_text
assert 'SHIFT_RECOVERY_TARGET_IMAGE="$target_image"' in remote_text
PY
bash -n "$tmp/remote.sh"

# El mismo patrón flock serializa dos cambios que comparten DEPLOY_PATH.
lockdir="$tmp/lock"
mkdir "$lockdir"
(
  cd "$lockdir"
  exec 9>>.deploy-dev.lock
  flock -w 10 9
  printf 'first-start\n' >> "$tmp/trace"
  sleep 1
  printf 'first-end\n' >> "$tmp/trace"
) &
first=$!
sleep 0.2
(
  cd "$lockdir"
  exec 9>>.deploy-dev.lock
  flock -w 10 9
  printf 'second-start\n' >> "$tmp/trace"
  printf 'second-end\n' >> "$tmp/trace"
) &
second=$!
wait "$first" "$second"
mapfile -t trace < "$tmp/trace"
test "${trace[0]}" = first-start
test "${trace[1]}" = first-end
test "${trace[2]}" = second-start
test "${trace[3]}" = second-end
test -f "$lockdir/.deploy-dev.lock"
echo 'Workflow de recuperación DEV: lock, SSH única y rollback ok'
