#!/usr/bin/env bash
# Ejecuta el bloque real del workflow con respuestas locales, sin red ni esperas.
set -euo pipefail
cd "$(dirname "$0")/../.."
workflow=.github/workflows/auto-merge.yml
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
sed -n '/^        run: |$/,$ { s/^          //p; }' "$workflow" > "$tmp/workflow.sh"
grep -q 'enqueuePullRequest' "$tmp/workflow.sh"
bash -n "$tmp/workflow.sh"

# Una llamada simulada debe consumir la misma consulta y el mismo filtro jq.
gh() {
  if printenv QUEUE_TOKEN >/dev/null; then return 80; fi
  local args="$*" filter="${!#}" entry=null
  if [[ "$args" == *enqueuePullRequest* ]]; then
    echo enqueue >> "$tmp/calls"
    [[ "$GH_TOKEN" == writer && "$args" == *'expectedHeadOid:$head'* &&
       "$args" == *'id=PR_TEST'* && "$args" == *'head=abc123'* ]] || return 81
    [[ "$case_name" != rejected ]] || return 82
    touch "$tmp/queued"
    return 0
  fi
  [[ "$GH_TOKEN" == reader ]] || return 83
  if [[ "$args" == *check-runs* ]]; then
    echo checks >> "$tmp/calls"
    [[ "$args" == *'/commits/def456/check-runs?'* ]] || return 84
    [[ "$case_name" != check_error ]] || return 87
    local app=github-actions
    [[ "$case_name" != missing ]] || app=other-app
    jq -r "$filter" <<< "{\"check_runs\":[{\"app\":{\"slug\":\"github-actions\"},\"name\":\"Calidad\"},{\"app\":{\"slug\":\"$app\"},\"name\":\"SonarCloud\"}]}"
    return
  fi
  [[ "$args" == *'baseRefName:"develop"'* && "$args" == *'--paginate'* ]] || return 85
  [[ "$args" == *'mergeQueueEntry{ id '* ]] || return 88
  local approval=APPROVED draft=false state=CLEAN extra=""
  case "$case_name" in
    unapproved) approval=REVIEW_REQUIRED ;;
    draft) draft=true ;;
    unstable) state=UNSTABLE ;;
    existing) touch "$tmp/queued" ;;
    list_error) return 86 ;;
  esac
  if [[ -f "$tmp/queued" ]]; then
    entry='{"id":"ENTRY_A","position":1,"state":"AWAITING_CHECKS","headCommit":{"oid":"def456"}}'
  fi
  case "$case_name" in
    no_group) entry='{"id":"ENTRY_A","position":1,"state":"QUEUED","headCommit":null}' ;;
    waiting) entry='{"id":"ENTRY_A","position":2,"state":"QUEUED","headCommit":null}' ;;
    requeued|group_lost|entry_changed)
      # Otra PR mantiene vivo el barrido seis minutos. La primera espera
      # acaba al aparecer el commit o al sustituirse la entrada en la cola.
      local entry_id=ENTRY_A commit=null
      if (( intento <= 7 )); then
        extra=',{"id":"PR_2","number":81,"headRefOid":"abc124","reviewDecision":"APPROVED","mergeStateStatus":"BLOCKED","isDraft":false}'
      fi
      if [[ "$case_name" == entry_changed ]]; then
        if (( intento >= 5 )); then entry_id=ENTRY_B; fi
      else
        if (( intento >= 2 && intento <= 6 )); then commit='{"oid":"def456"}'; fi
        if [[ "$case_name" == requeued ]] && (( intento >= 7 )); then entry_id=ENTRY_B; fi
      fi
      if (( intento >= 8 )); then commit='{"oid":"def456"}'; fi
      entry=$(jq -cn --arg id "$entry_id" --argjson commit "$commit" \
        '{id:$id,position:1,state:"QUEUED",headCommit:$commit}')
      ;;
  esac
  jq -r "$filter" <<JSON
{"data":{"repository":{"pullRequests":{"nodes":[
  {"id":"PR_TEST","number":80,"headRefOid":"abc123","reviewDecision":"$approval",
   "mergeStateStatus":"$state","isDraft":$draft,"mergeQueueEntry":$entry}$extra
]}}}}
JSON
}

# Adelanta el reloj de Bash para ejercitar el límite de cinco minutos.
sleep() { SECONDS=$((SECONDS + $1)); }

check_case() {
  local case_name=$1 token=$2 expected=$3 count=$4 message=$5 result=0
  : > "$tmp/calls"
  rm -f "$tmp/queued"
  (
    export GH_TOKEN=reader GH_REPO=Global-sportt/api QUEUE_TOKEN="$token"
    source "$tmp/workflow.sh"
  ) > "$tmp/log" 2>&1 || result=$?
  if [[ "$result" != "$expected" || $(grep -c '^enqueue$' "$tmp/calls") != "$count" ]] ||
      ! grep -Fq "$message" "$tmp/log" || grep -Eq 'reader|writer' "$tmp/log"; then
    echo "Falló $case_name" >&2
    cat "$tmp/log" >&2
    exit 1
  fi
  echo "OK $case_name"
}

check_case clean writer 0 1 'dos controles de cola en def456'
check_case unstable writer 0 1 'dos controles de cola en def456'
check_case unapproved writer 0 0 'Barrido 1'
check_case draft writer 0 0 'Barrido 1'
check_case existing writer 0 0 'dos controles de cola en def456'
check_case missing writer 1 1 'sin controles: SonarCloud'
check_case no_token '' 1 0 'AUTO_MERGE_TOKEN'
check_case default_token reader 1 0 'AUTO_MERGE_TOKEN'
check_case rejected writer 1 1 'No se pudo encolar'
check_case list_error writer 1 0 'No se pudo listar'
check_case check_error writer 1 1 'No se pudieron consultar'
check_case no_group writer 1 0 'sin commit de cola'
check_case waiting writer 0 0 'posición 2'
check_case requeued writer 0 0 'Barrido 8'
check_case group_lost writer 0 0 'Barrido 8'
check_case entry_changed writer 0 0 'Barrido 8'
