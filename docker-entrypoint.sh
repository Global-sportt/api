#!/bin/sh
set -eu

echo "aplicando migraciones"
npx prisma migrate deploy

echo "arrancando"
exec node dist/main.js
