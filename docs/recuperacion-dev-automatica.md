# Recuperación automática de DEV

Este flujo mantiene la pareja de emergencia que usa
`scripts/ops/shift-recovery-pair.sh` (API de reserva + portal probado fijados
por ID en `.shift-recovery-pair`) y automatiza solo lo necesario para que un
cambio de esquema no deje el despliegue sin recuperación. No hay hook de
cliente, registro de imágenes ni clasificador SQL: la decisión de aceptar una
expansión se revisa y se versiona en Git, y la garantía funcional sale de un
ensayo aislado real con PostgreSQL 16 y Cerbos 0.58.

## Lock de host y sesión SSH única

API y cliente toman el mismo lock en el `DEPLOY_PATH`:

```bash
cd "$DEPLOY_PATH"
exec 9>>.deploy-dev.lock
flock -w 900 9
```

Debe adquirirse **antes de mutar cualquier estado compartido** (archivos,
imágenes, contenedores, manifiestos) y conservarse hasta terminar la
comprobación de salud y, si aplica, el rollback en la **misma sesión SSH**. El
workflow `.github/workflows/deploy-dev.yml` ejecuta el despliegue completo en
un único bloque remoto bajo ese lock; no hay pasos de salud o reversión en
sesiones SSH separadas. El cliente sigue el mismo contrato para sus cambios de
portal.

## Pareja de emergencia independiente del portal activo

- `.shift-recovery-pair` guarda `API_RESERVA PORTAL_FIJADO HASH_ESQUEMA_OBJETIVO`.
  La pareja se ensaya y se fija; no se reconstruye automáticamente en cada
  despliegue.
- El portal activo se acepta en `check` si su ID de imagen coincide con el
  portal fijado **o** si la imagen activa (verificada por su ID Docker
  completo) tiene la etiqueta:
  `org.global-sportt.shift-contract=cash-v1`.
  El cliente solo emite esa etiqueta tras pasar las pruebas del contrato de
  caja PR38. Un portal con otro ID sin esa etiqueta bloquea el despliegue.
- La recuperación `restore` sigue recreando la pareja completa con el portal
  fijado y conserva las validaciones de configuración Compose, redes, puertos,
  `.shift-site-routes` y recreaciones interrumpidas de `site`.
- `api_only` conserva su manifiesto separado `.shift-recovery-api` y la
  exigencia de que no haya portal activo en el proyecto Compose.

## Cambio de hash: última API estable solo con expansión revisada

El hash real se calcula desde la imagen candidata
(`scripts/ops/shift-recovery-pair.sh schema-id`). Si coincide con el del
manifiesto, se reutiliza la pareja existente sin repetir ensayo.

Si cambia el hash:

1. Se toma la **última API estable activa** (imagen del contenedor `node` del
   proyecto Compose), que debe ser distinta de la candidata, tener lector de
   contraseñas compatible y conservar el mismo hash que el manifiesto actual.
2. La transición `hash_origen hash_destino` debe existir exactamente en
   `scripts/ops/dev-recovery-expansions.txt`, revisada y versionada en Git. Sin
   esa línea se aborta antes de migrar y se mantiene la ruta manual estricta de
   `docs/despliegue-caja-turnos.md`.
3. `scripts/ops/dev_recovery.py prepare` ejecuta un ensayo aislado real en una
   red Docker propia y desechable (sin secretos reales ni red externa):
   - PostgreSQL 16 y Cerbos 0.58 aislados.
   - Migraciones reales desde el esquema de la última API estable hasta el
     esquema objetivo (`prisma migrate deploy` con la imagen candidata).
   - `authz:reconcile` + `authz:check` de la candidata (`AUTHZ_SHIFT_GRANTS_VERIFIED`),
     `db:seed`, verificación de deriva de migraciones (`check-migration-drift.sh`),
     y `authz:reconcile` + `authz:check` de la reserva sobre el esquema objetivo.
   - Arranque real de la API de reserva y de la candidata contra la misma base y
     Cerbos: `health/ready`, login, `/auth/me`, `/auth/me/permissions`,
     permisos Cerbos (`/admin/plans`) y operaciones de caja de la reserva
     (apertura, retiro y cierre) escribiendo sobre el esquema objetivo.
4. Solo si el ensayo pasa se registra la evidencia
   `.shift-recovery-evidence/<modo>-<reserve_id>-<hash_destino>.json` ligada a
   los IDs y hashes origen/destino, se prepara el plan completo y se fija el
   manifiesto atómicamente con `pin`/`pin-api` usando
   `SHIFT_RECOVERY_TARGET_SCHEMA`. Antes de autorizar la migración se ejecutan
   sobre el entorno real las mismas comprobaciones que en la ruta rápida
   (`check` o `check-api`; en `api_only` se reutiliza `verify_api_only` para
   exigir que el portal esté detenido o ausente, y `check`/`check-api` valida
   hash/evidencia, portal activo y compatibilidad de la candidata). La
   preparación es transaccional: si falla el plan, `pin` o
   `check`/`check-api`, se restauran el manifiesto, el plan, la evidencia y
   `.shift-site-routes` previos. El manifiesto conserva el hash objetivo; la
   reserva puede tener el hash origen y la evidencia vincula ambos.
5. Los siguientes despliegues con el mismo hash objetivo pasan por el camino
   rápido de `check`, sin repetir el ensayo.

Variables opcionales del ensayo: `DEV_RECOVERY_POSTGRES_IMAGE` (por defecto
`postgres:16-alpine` si está local) y `DEV_RECOVERY_CERBOS_IMAGE` (por defecto
`ghcr.io/cerbos/cerbos:0.58.0` o `cerbos/cerbos:0.58.0` si está local). Los
contenedores/redes del ensayo se eliminan siempre al terminar.

## Reversión y evidencias

- `restore`/`restore-api` ejecuta `prisma migrate status` con una **imagen del
  esquema objetivo** (no con la reserva antigua). En la automatización se pasa
  la imagen candidata en `.deploy-rollback-<run>.target` /
  `SHIFT_RECOVERY_TARGET_IMAGE`; en manual se busca una imagen local con el
  hash objetivo (incluida la candidata registrada en la evidencia).
- Si la reserva tiene un hash distinto del objetivo, `check` y `restore` exigen
  la evidencia del ensayo; si falta o no coincide, abortan.
- `restore` nunca aplica migraciones ni restaura la base de datos: solo valida
  el estado de Prisma, reconcilia/comprueba permisos y recrea la pareja de
  emergencia. Ante una migración incompleta, un estado ambiguo o falta de
  prueba, el despliegue falla y se mantiene la pausa para la ruta manual.
- El workflow deja el rollback y su comprobación de salud dentro de la misma
  sesión SSH y del mismo lock. Si el fallo ocurre antes de iniciar la
  migración, restaura el manifiesto previo y no toca el contenedor que sirve.

## Backup, turnos y controles previos

Antes de una migración con cambio de esquema, `dev_recovery.py guard`:

- exige `0` turnos abiertos (`shifts.status = 'open'`, o `0` si la tabla aún no
  existe);
- crea una copia lógica `pg_dump --format=custom` desde el contenedor `db`,
  con permisos `0600`, cabecera `PGDMP` verificada y `.sha256` en
  `.shift-recovery-backups/pre-migration-<run>.dump`; no sobrescribe copias
  existentes, no las borra automáticamente y **nunca** restaura la base.

Se conservan las precauciones manuales de `docs/despliegue-caja-turnos.md`,
`docs/despliegue-y-reversion.md` y `scripts/ops/prepare-shift-recovery.sh`
(congelar escritores, copia externa y ensayo cuando se cambia el contrato de
caja). El chequeo automático de turnos y la copia no sustituyen esa ventana en
cambios de contrato no expansivos.

## Límites

- No se reconstruyen imágenes de reserva ni se regenera el cliente Prisma. La
  última API estable debe contener ya el lector compatible y el contrato de
  caja; si no sirve, se usa la ruta manual.
- No se admite una expansión que no esté revisada y ligada por ambos hashes en
  Git; no hay análisis automático de SQL. Los cambios destructivos, retiradas
  de contrato, cambios de catálogo de permisos que rompan la verificación de la
  reserva o cambios de políticas Cerbos que fallen el ensayo deben pasar por la
  pareja manual.
- El ensayo es aislado y sintético (no usa datos ni secretos reales); no
  demuestra compatibilidad visual del portal más allá de la etiqueta
  `cash-v1` del cliente ni restaura backups automáticamente.
- No hay hook de cliente, registro GHCR ni poda de imágenes en esta entrega.

## Pruebas

- `scripts/ci/test-shift-recovery-pair.sh`: contrato de pareja, `api_only`,
  portal activo por ID o etiqueta `cash-v1`, evidencia ligada a IDs/hashes,
  rechazo sin evidencia, `restore` con `migrate status` usando imagen objetivo
  y rutas de error de Compose/rutas.
- `python3 -m unittest scripts/ci/test_dev_recovery.py`: puerta de expansión
  revisada, guard de turnos, backup y fallos.
- `.github/workflows/ci.yml` ejecuta ambas pruebas.
- `scripts/ops/dev_recovery.py prepare` **no es de solo lectura**: si se usa el
  `DEPLOY_PATH` real de DEV como `--root`, escribe la evidencia en
  `.shift-recovery-evidence/`, ejecuta `pin`/`pin-api` con
  `SHIFT_RECOVERY_TARGET_SCHEMA` y actualiza `.shift-recovery-plan`; el
  manifiesto queda asociado al hash del esquema candidato aunque DEV todavía no
  se haya migrado (y se restaura el estado previo si falla la preparación).
- Para probar `prepare` sin modificar la reserva de DEV, crea un entorno
  aislado con `--root` desechable (`mktemp -d`) y un `docker-compose.yml`
  propio con un servicio `node` mínimo y un `DATABASE_URL` sintético; no
  copies el `.env` del host ni uses credenciales, datos o recursos reales.
  Exporta un `COMPOSE_PROJECT_NAME` exclusivo del ensayo (no reutilices el
  nombre de proyecto ni contenedores/redes de DEV) y usa imágenes locales de
  reserva disponibles: la API activa que actúa de reserva, la imagen
  candidata, y las imágenes de PostgreSQL/Cerbos del ensayo
  (`DEV_RECOVERY_POSTGRES_IMAGE`, `DEV_RECOVERY_CERBOS_IMAGE`, por ejemplo
  `postgres:16-alpine` y `cerbos/cerbos:0.58.0`). Copia al directorio
  desechable el manifiesto previo correspondiente (`.shift-recovery-pair` o
  `.shift-recovery-api`).
- Tanto la ruta rápida como la expansión ejecutan `check`/`check-api` antes
  de dar `prepare` por bueno, así que el entorno aislado debe superar esas
  comprobaciones:
  - En `mode=pair`, la imagen del portal fijado en el manifiesto debe existir
    localmente y arranca en ese proyecto un servicio `site` activo con un
    portal compatible: la misma imagen fijada en el manifiesto o una imagen
    con la etiqueta `org.global-sportt.shift-contract=cash-v1`. Un portal
    activo sin esa etiqueta y con ID distinto del fijado hace fallar `check`;
    `prepare` restaura entonces manifiesto, plan, evidencia y
    `.shift-site-routes` previos.
  - En `mode=api`, no debe haber `site` activo en el proyecto; `check-api`
    reutiliza `verify_api_only` y exige el portal ausente o detenido.
- `pin`/`pin-api` también tienen efecto fuera de `--root`: ejecutan
  `docker tag` en el daemon local (`shift-recovery-api:<hash>` y
  `shift-recovery-site:<hash>`). Esos tags se crean o actualizan aunque
  `--root` sea temporal y no se revierten si `check` falla y se restaura el
  estado de archivos; anota los tags preexistentes y elimina al terminar solo
  los que haya creado el ensayo. Al final, baja el Compose aislado con
  `docker compose down --remove-orphans`, borra el directorio desechable y
  verifica que no queden contenedores/redes del proyecto exclusivo ni del
  ensayo.
- Un ensayo con `--root "$DEPLOY_PATH"` sí modifica la configuración de
  recuperación de DEV (evidencia, plan, manifiesto y tags), no es un ensayo
  aislado.
