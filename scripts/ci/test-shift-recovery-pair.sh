#!/usr/bin/env bash
# Ejercicio de Compose con imágenes desechables. No usa las credenciales de la API.
set -euo pipefail
tool=$PWD/scripts/ops/shift-recovery-pair.sh
cd "$(mktemp -d)"
export COMPOSE_PROJECT_NAME=shiftrecoverytest
trap 'docker compose down --remove-orphans' EXIT
cat > docker-compose.yml <<'YAML'
services:
  node:
    image: shift-test:next
    command: ["sleep", "infinity"]
    volumes:
      - ./check:/check
  site:
    ports: ["127.0.0.1::8000"]
    image: shift-test:next
    command: ["sleep", "infinity"]
  db:
    image: postgres:16
    command: ["sleep", "infinity"]
YAML
mkdir check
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
RUN mkdir -p scripts && echo AUTHZ_SHIFT_GRANTS_VERIFIED > scripts/authz-reconcile.ts
RUN mkdir -p prisma/migrations/20261217200000_shift_cash_history node_modules/.bin \
 && echo 'SELECT 1;' > prisma/migrations/20261217200000_shift_cash_history/migration.sql \
 && printf '#!/bin/sh\ntest "$*" = "migrate status"\n' > node_modules/.bin/prisma \
 && printf '#!/bin/sh\ntest "$*" = "dist/main.js" || exit 1\nexec sleep infinity\n' > /usr/local/bin/node \
 && chmod +x node_modules/.bin/prisma /usr/local/bin/node
ARG SCHEMA=one
RUN echo "$SCHEMA" > prisma/schema.prisma
ARG VERSION
LABEL version=$VERSION
DOCKER
for version in next standby web; do
  docker build -q --build-arg VERSION="$version" -t "shift-test:$version" .
done
docker build -q --build-arg SCHEMA=two -t shift-test:foreign .
if bash "$tool" check shift-test:next; then exit 1; fi
bash "$tool" pin shift-test:standby shift-test:web
if bash "$tool" restore; then exit 1; fi
docker compose up -d
if bash "$tool" check shift-test:foreign; then exit 1; fi
if bash "$tool" check shift-test:standby; then exit 1; fi
bash "$tool" check shift-test:next
touch check/fail
before=$(docker compose ps -q node)
if bash "$tool" restore; then exit 1; fi
test -f check/reconciled
test "$before" = "$(docker compose ps -q node)"
rm check/fail check/reconciled
db=$(docker compose ps -q db)
port=$(docker compose port site 8000)
test -n "$port"
docker compose stop site
if bash "$tool" check shift-test:next; then exit 1; fi
bash "$tool" restore
test "$port" = "$(docker compose port site 8000)"
test -f check/verified
test -n "$db"
test "$db" = "$(docker compose ps -q db)"
