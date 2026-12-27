#!/usr/bin/env bash
# Ejercicio de Compose con imágenes desechables. No usa las credenciales de la API.
set -euo pipefail
tool=$PWD/scripts/ops/shift-recovery-pair.sh
reader=$PWD/scripts/ci/check-password-reader.cjs
cd "$(mktemp -d)"
export COMPOSE_PROJECT_NAME=shiftrecoverytest
trap 'docker compose down --remove-orphans' EXIT
cat > docker-compose.yml <<'YAML'
services:
  node:
    environment:
      DATABASE_URL: postgresql://db/fixture
    image: shift-test:next
    command: ["sleep", "infinity"]
    volumes:
      - ./check:/check
  site:
    configs: [portal]
    ports: ["127.0.0.1::8000"]
    image: shift-test:web
    command: ["sleep", "infinity"]
  db:
    image: postgres:16
    command: ["sleep", "infinity"]
configs:
  portal:
    file: ./portal.conf
YAML
touch portal.conf other.conf
mkdir check
cp "$reader" expected-reader.cjs
cat > node <<'SH'
#!/bin/sh
set -eu
if [ "$*" = "-" ]; then
  cmp - /app/expected-reader.cjs
  test ! -f /app/old-reader
  exit
fi
test "$*" = "dist/main.js" || exit 1
exec sleep infinity
SH
cat > npm <<'SH'
#!/bin/sh
set -eu
case "$*" in
  "run authz:reconcile") touch /check/reconciled ;;
  "run authz:check") test -f /check/reconciled && test ! -f /check/fail && touch /check/verified && echo 'AUTHZ_SHIFT_GRANTS_VERIFIED' ;;
  *) exit 1 ;;
esac
SH
cat > Dockerfile <<'DOCKER'
FROM postgres:16
WORKDIR /app
COPY --chmod=755 npm /usr/local/bin/npm
COPY --chmod=755 node /usr/local/bin/node
COPY expected-reader.cjs ./expected-reader.cjs
ARG OLD_READER=no
RUN if [ "$OLD_READER" = yes ]; then touch /app/old-reader; fi
RUN mkdir -p scripts && echo AUTHZ_SHIFT_GRANTS_VERIFIED > scripts/authz-reconcile.ts
RUN mkdir -p prisma/migrations/20261217200000_shift_cash_history node_modules/.bin \
 && echo 'SELECT 1;' > prisma/migrations/20261217200000_shift_cash_history/migration.sql \
 && printf '#!/bin/sh\ntest "$*" = "migrate status"\n' > node_modules/.bin/prisma \
 && chmod +x node_modules/.bin/prisma /usr/local/bin/node
ARG SCHEMA=one
RUN echo "$SCHEMA" > prisma/schema.prisma
RUN if [ "$SCHEMA" != old ]; then \
      mkdir -p prisma/migrations/20261225193000_widen_cash_balances && \
      echo 'SELECT 1;' > prisma/migrations/20261225193000_widen_cash_balances/migration.sql && \
      echo 'expectedCashWide cashDifferenceWide' >> prisma/schema.prisma; fi
ARG VERSION
LABEL version=$VERSION
DOCKER
for version in next standby web; do
  docker build -q --build-arg VERSION="$version" -t "shift-test:$version" .
done
docker build -q --build-arg OLD_READER=yes -t shift-test:incompatible .
standby=$(docker image inspect --format '{{.Id}}' shift-test:standby)
test "$(bash "$tool" check-reader shift-test:standby)" = "$standby"
incompatible=$(docker image inspect --format '{{.Id}}' shift-test:incompatible)
docker tag "$incompatible" "shift-recovery-api:${incompatible#sha256:}"
reject_reader() {
  if bash "$tool" "$@" 2>reader.log; then exit 1; fi
  grep -q 'Lector de contraseñas incompatible' reader.log
}
reject_reader check-reader shift-test:incompatible
reject_reader pin-api shift-test:incompatible
reject_reader pin shift-test:incompatible shift-test:web
docker build -q --build-arg SCHEMA=old -t shift-test:old .
if bash "$tool" pin-api shift-test:old; then exit 1; fi
docker build -q --build-arg SCHEMA=two -t shift-test:foreign .
if bash "$tool" check shift-test:next; then exit 1; fi
bash "$tool" pin shift-test:standby shift-test:web
if bash "$tool" restore; then exit 1; fi
bash "$tool" pin-api shift-test:standby
# El manifiesto anterior pudo fijar una API con el mismo esquema sin lector.
for mode in api pair; do
  manifest=.shift-recovery-$mode
  suffix=
  if [ "$mode" = api ]; then suffix=-api; fi
  cp "$manifest" saved
  sed "s/^$standby /$incompatible /" saved > "$manifest"
  reject_reader "check$suffix" shift-test:next
  reject_reader "restore$suffix"
  test ! -f check/reconciled
  mv saved "$manifest"
done
reject_reader check-api shift-test:incompatible
bash "$tool" check-api shift-test:next
if bash "$tool" check-api shift-test:foreign; then exit 1; fi
bash "$tool" restore-api
test -z "$(docker compose ps --all -q site)"
test -n "$(docker compose ps -q node)"
rm -f check/verified check/reconciled
docker compose up -d
if bash "$tool" check-api shift-test:next; then exit 1; fi
if bash "$tool" restore-api; then exit 1; fi
if bash "$tool" check shift-test:foreign; then exit 1; fi
if bash "$tool" check shift-test:standby; then exit 1; fi
bash "$tool" pin shift-test:standby shift-test:next
if bash "$tool" check shift-test:next; then exit 1; fi
bash "$tool" pin shift-test:standby shift-test:web
bash "$tool" check shift-test:next
reject_reader check shift-test:incompatible
# Un override exclusivo de node no debe redirigir la recuperación.
cat > docker-compose.override.yml <<'YAML'
services:
  node:
    environment:
      DATABASE_URL: postgresql://db/other_fixture
YAML
if bash "$tool" check shift-test:next 2>check/error; then exit 1; fi
if bash "$tool" restore 2>>check/error; then exit 1; fi
cat > docker-compose.override.yml <<'YAML'
services:
  node:
    environment:
      SESSION_KEY: test-only-override
YAML
if bash "$tool" check shift-test:next 2>>check/error; then exit 1; fi
if bash "$tool" restore 2>>check/error; then exit 1; fi
test "$(grep -c 'cambiaría la configuración de node' check/error)" = 4
cat > docker-compose.override.yml <<'YAML'
configs:
  portal:
    file: ./other.conf
YAML
if bash "$tool" check shift-test:next; then exit 1; fi
if bash "$tool" restore; then exit 1; fi
if grep -Eq 'postgresql://|test-only-override' check/error; then exit 1; fi
test ! -e check/reconciled
rm docker-compose.override.yml
touch check/fail
before=$(docker compose ps -q node)
if bash "$tool" restore; then exit 1; fi
test -f check/reconciled
test "$before" = "$(docker compose ps -q node)"
rm check/fail check/reconciled
db=$(docker compose ps -q db)
port=$(docker compose port site 8000)
test -n "$port"
original=$(docker compose ps -q site)
name=$(docker inspect -f '{{.Name}}' "$original")
# Compose ha usado tanto el ID como el nombre lógico para marcar un reemplazo.
replacement() {
  docker create --name "${original:0:12}_${name#/}" \
    --label "com.docker.compose.project=$COMPOSE_PROJECT_NAME" \
    --label com.docker.compose.service=site \
    --label com.docker.compose.container-number=1 \
    --label com.docker.compose.config-hash=test \
    --label com.docker.compose.oneoff=False \
    --label "com.docker.compose.replace=${2:-site-1}" "$1" sleep infinity
}
# Fallo antes de detener el original.
pending=$(replacement shift-test:web "$original")
bash "$tool" restore
if docker inspect "$pending" >/dev/null 2>&1; then exit 1; fi
test "$port" = "$(docker compose port site 8000)"
assert_saved_site() {
  test "$(docker compose ps -q site)" = "$(python3 -c 'import json; print(json.load(open(".shift-site-routes"))["container_id"])')"
}
assert_saved_site
original=$(docker compose ps -q site)
name=$(docker inspect -f '{{.Name}}' "$original")
# Fallo después de detener el original.
docker compose stop site
if bash "$tool" check shift-test:next; then exit 1; fi
foreign=$(replacement shift-test:next)
if bash "$tool" restore; then exit 1; fi
docker inspect "$foreign" "$original" >/dev/null
docker container rm "$foreign"
pending=$(replacement shift-test:web)
test "$(docker compose ps --all -q site | wc -l)" = 2
bash "$tool" restore
if docker inspect "$pending" >/dev/null 2>&1; then exit 1; fi
test "$(docker compose ps --all -q site | wc -l)" = 1
test "$port" = "$(docker compose port site 8000)"
assert_saved_site
test -f check/verified
test -n "$db"
test "$db" = "$(docker compose ps -q db)"
