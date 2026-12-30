# Despliegue y reversión segura

Procedimiento para publicar una imagen y, sobre todo, para **volver a la imagen
anterior sin dejar la base y los permisos desincronizados**. Aplica a cualquier
release; los nombres concretos de migraciones y códigos son los de este bloque y
se sustituyen por los de la release que se esté revirtiendo.

Reglas que hacen la reversión delicada:

1. **Las migraciones son solo de ida.** Prisma no genera `down`: la imagen
   anterior no deshace el esquema y `prisma migrate deploy` con el código viejo
   no revierte nada.
2. **El reconcile de permisos es aditivo.** `npm run authz:reconcile` hace
   `upsert` del catálogo y ajusta las concesiones de los grupos, pero **no borra
   códigos** que ya no estén en su `PERMISSION_CATALOG`.
3. **La API se niega a arrancar con un catálogo que no coincide.**
   `AuthzCatalogPreflight` corre en `onApplicationBootstrap` y
   `assertCatalogMatches` informa cada diferencia, incluida `sobra en la base:
   <code>` para los códigos que la imagen anterior no conoce. Por eso **arrancar
   la imagen previa sola falla** después de reconciliar la base con la nueva.
4. **La base no se "arregla" a mano.** Permisos, concesiones, datos y la tabla
   `_prisma_migrations` deben volver juntos y desde el mismo respaldo. Borrar
   filas de `permissions`/`security_group_permissions` o editar
   `_prisma_migrations` en producción deja la base sin auditoría, con el
   ledger desincronizado del esquema real y con el preflight fallando en el
   sentido contrario (`falta en la base: <code>`). Si hace falta revertir, se
   restaura el respaldo coordinado.
5. **El respaldo es una foto, no un delta.** Todo lo que se escriba después del
   instante del `pg_dump` —reservas, cobros, cargos de DaviPay, avisos ya
   despachados— no está en el respaldo y una restauración a ciegas lo borra.
   Por eso el snapshot se toma con los escritores congelados y, si aun así se
   admitieron escrituras, se reconcilian antes de cambiar el tráfico (ver
   «Escrituras posteriores al snapshot»).

## Antes de desplegar (obligatorio)

### Preflight de configuración, antes de congelar

Con la pasarela en modo real (`DAVIPAY_ENABLED=true`, `DAVIPAY_TEST_MODE=false`
y sin `DAVIPAY_USE_MOCK`) el arranque exige `DAVIPAY_VALIDATION_BASE_URL` y solo
acepta un **origen https puro**: sin ruta, sin query, sin fragmento y sin un `?`
o `#` vacíos al final (`https://host?` se rechaza igual que
`https://host?ref=1`). Sin esa base el webhook no puede autenticar el cobro y el
cliente paga sin que se confirme la reserva, la inscripción o el plan.

Ese error se descubre al arrancar, es decir, ya con los escritores congelados y
la migración aplicada. Por eso se valida **antes** de congelar, con el entorno
de la release y la imagen nueva, sin tocar la base:

```bash
# Preflight del arranque: mismo validador que usa el ConfigModule.
# `--entrypoint node` es obligatorio: el entrypoint de la imagen
# (`docker-entrypoint.sh`) IGNORA los argumentos, aplica siempre
# `prisma migrate deploy` y termina en `exec node dist/main.js`. Sin este flag,
# `node -e …` no se ejecuta: la imagen migra la base VIVA y arranca Nest —justo
# lo que el preflight existe para evitar— y el contenedor queda sirviendo.
docker run --rm \
  --entrypoint node \
  --env-file <entorno-de-la-release> \
  <imagen-nueva> \
  -e "require('./dist/config/env').validateEnv(process.env)"
# exit 1 → falta DAVIPAY_VALIDATION_BASE_URL o no es un origen https limpio.
```

Antes de dar el preflight por bueno se comprueba que la ruta del validador
existe **en la imagen** (no solo en el árbol local: `dist/` puede venir de otro
build) y que exporta la función que se invoca:

```bash
docker run --rm --entrypoint sh <imagen-nueva> -c \
  'test -f dist/config/env.js && node -e "process.exit(typeof require(\"./dist/config/env\").validateEnv === \"function\" ? 0 : 1)"'
# exit 0 → la ruta y el símbolo existen en esta imagen; si no, el preflight de
# arriba fallaría con MODULE_NOT_FOUND y no habría validado nada.
```

Si el preflight falla, se corrige el secreto y se repite **antes** del
congelamiento. No se empieza a congelar escritores ni a migrar con la
configuración a medias.

```bash
# 1. Congelar escritores antes de la foto: drenar la versión en producción,
#    detener API, workers y cron (`subscriptions:daily` incluido) y comprobar
#    que no queda ninguna sesión escribiendo.
export PGHOST=<host> PGPORT=5432 PGUSER=<rol> PGDATABASE=<base>
export PGPASSFILE=<ruta fuera del repo>/pgpass        # 0600, o PGPASSWORD del gestor de secretos
psql -Atc "select count(*) from pg_stat_activity
            where datname = current_database()
              and state <> 'idle' and pid <> pg_backend_pid()"   # debe salir 0

# 2. Snapshot lógico con parámetros libpq — nunca reutilizando DATABASE_URL
pg_dump --format=custom --no-password --file=pre-release.dump
docker image inspect <imagen-anterior> --format '{{.Id}}'

# 3. El código nuevo, contra la base tal como está hoy
npm run authz:check         # exit 1 = hay códigos por crear o campos distintos
# 4. Aplicar catálogo y concesiones, después migraciones, recién entonces arrancar
npm run authz:reconcile
npx prisma migrate deploy
npm run db:verify-constraints
```

Orden: `authz:reconcile` antes de `migrate deploy` y antes de arrancar la API.
El arranque valida el catálogo, no las migraciones.

### El respaldo no usa el `DATABASE_URL` de Prisma

`DATABASE_URL` termina en `?schema=public` (o el esquema de turno): es un
parámetro **de Prisma**, no de libpq, y `pg_dump`/`pg_restore` lo rechazan
(`invalid URI query parameter: "schema"`). Además, una URI en la línea de
comandos queda visible en `ps` y en el historial del shell, con la contraseña
dentro. El respaldo se hace con variables `PG*` y la contraseña por
`PGPASSFILE` (0600) o por el gestor de secretos, como en el bloque de arriba;
nunca con `--dbname "postgresql://usuario:<clave>@…"`. Para las herramientas que
sí son de Prisma (`npm run authz:check`, `db:verify-constraints`) se sigue
usando `DATABASE_URL` con su `?schema=`, que ahí es válido.

## Reversión en DEV con la pareja de emergencia

En DEV, la reversión de aplicación usa la pareja de emergencia probada y
fijada por `scripts/ops/shift-recovery-pair.sh` bajo el lock
`.deploy-dev.lock` y en la misma sesión SSH que el despliegue, la salud y el
rollback. El detalle de portales compatibles por etiqueta, evidencias de
expansión revisada y ensayo aislado está en
`docs/recuperacion-dev-automatica.md`. `restore` nunca restaura la base: el
respaldo sigue siendo el procedimiento manual coordinado de abajo.

## Reversión: restaurar el respaldo coordinado

La única reversión soportada es **restaurar el snapshot previo** de forma
coordinada. No se borran permisos ni datos a mano y no se edita
`_prisma_migrations` en producción: el respaldo trae esquema, catálogo,
concesiones, datos y ledger consistentes entre sí, que es exactamente lo que la
imagen anterior espera.

### Procedimiento

La restauración **no se aplica encima de la base viva**. Se restaura en una base
vacía, se verifica allí y solo entonces se cambia el tráfico: así un dump
incompleto o un `pg_restore` a medias no deja producción rota y se puede
abortar sin tocar nada.

```bash
# 1. Sacar la imagen nueva de rotación (balanceador/ASG) y esperar el drenaje.
# 2. Congelar todas las escrituras (API, workers, cron, `subscriptions:daily`) y
#    respaldar la base actual antes de tocar nada: es la única copia de lo que
#    se escribió desde el snapshot previo.
export PGHOST=<host> PGPORT=5432 PGUSER=<rol> PGDATABASE=<base>
export PGPASSFILE=<ruta fuera del repo>/pgpass        # 0600
psql -Atc "select count(*) from pg_stat_activity
            where datname = current_database()
              and state <> 'idle' and pid <> pg_backend_pid()"   # debe salir 0
pg_dump --format=custom --no-password --file=rollback-pre.dump

# 3. Restaurar en una base VACÍA, sin --clean y sin tocar la base viva.
#    El destino va SIEMPRE en `--dbname` explícito, y se nombra la base nueva.
#    Ojo: `pg_restore` sin `--dbname` NO se conecta a ninguna base —escribe el
#    script SQL por stdout y no restaura nada—; el riesgo real aparece si ese
#    stdout se canaliza a un `psql` sin `-d`, porque `psql` sí cae en
#    `PGDATABASE`, que es la base VIVA. Destino inequívoco o nada.
#    La contraseña va por PGPASSFILE, nunca en la URI.
createdb reservas_rb_<AAAAMMDD>
PGPASSFILE=<ruta fuera del repo>/pgpass \
  pg_restore \
    --dbname="host=<host> port=5432 user=<rol> dbname=reservas_rb_<AAAAMMDD>" \
    --no-owner --no-privileges --exit-on-error \
    pre-release.dump

# 4. Verificar la base restaurada (checklist siguiente) ANTES de cambiar nada.
#    Con el código de la IMAGEN ANTERIOR, no con el árbol actual: `authz:check`
#    compara contra el catálogo del código que lo ejecuta y la base restaurada
#    debe satisfacer al que va a servir. Lanzarlo desde la imagen nueva daría
#    por bueno un catálogo que la imagen anterior rechaza al arrancar.
#    `--entrypoint npm` en las DOS: el entrypoint de la imagen ignora los
#    argumentos, migraría la base restaurada y arrancaría Nest en vez de correr
#    el guion. Sin `--entrypoint`, estas dos verificaciones no verifican y dejan
#    un servidor sirviendo contra la base recién restaurada.
docker run --rm --entrypoint npm \
  --env-file <entorno-anterior-con-DATABASE_URL-restaurada> \
  <imagen-anterior> run authz:check
docker run --rm --entrypoint npm \
  --env-file <entorno-anterior-con-DATABASE_URL-restaurada> \
  <imagen-anterior> run db:verify-constraints

#    Equivalente sin imagen local: un worktree del tag anterior
#      git worktree add ../prev <tag-anterior> && (cd ../prev && npm ci)
#    con DATABASE_URL="postgresql://<rol>:<secreto>@<host>:5432/reservas_rb_<AAAAMMDD>?schema=public"
#    en el entorno (no en la línea de comandos).

# 5. Cambiar el tráfico: repuntar el secreto DATABASE_URL de la app a la base
#    restaurada (preferido) o renombrar ambas bases en la misma sesión, sin
#    conexiones abiertas:
#      ALTER DATABASE <base> RENAME TO <base>_rollback;
#      ALTER DATABASE reservas_rb_<AAAAMMDD> RENAME TO <base>;
# 6. Arrancar la imagen anterior con su propio entorno y correr el checklist
#    post-reversión contra lo que ya sirve.
```

`--dbname` es, además, la única forma segura de apuntar a la base nueva: sin él
`pg_restore` no restaura (emite el SQL por stdout) y, si ese texto se aplica con
un `psql` sin `-d`, cae en `PGDATABASE` —la base viva— por el valor por defecto
de `psql`, no porque `pg_restore` se conecte solo. Las herramientas de
Prisma sí usan su `DATABASE_URL` con `?schema=`, y esa URI —con el secreto—
viaja por `--env-file` o por el gestor de secretos, no por `ps` ni por el
historial.

`pg_restore` sin `--clean` sobre una base vacía falla si el dump trae
extensiones o roles que exigen privilegios: se resuelve con `--no-owner
--no-privileges` (como arriba) y creando antes las extensiones de base
(`btree_gist` en `public`), nunca con `--clean` sobre producción.

Tras restaurar, `_prisma_migrations` es la del snapshot: no se toca. Si el
respaldo no está disponible o la restauración no es viable, se detiene el
despliegue y se escala al dueño de la release; **no** se sustituye por borrados
manuales de `permissions`/`security_group_permissions` ni por un `DELETE` en
`_prisma_migrations`.

### Por qué no se revierte "quirúrgicamente" en producción

- El reconcile de permisos es aditivo: tras reconciliar con la imagen nueva, la
  base tiene códigos que la imagen anterior no conoce y el preflight la rechaza.
  La lista sale del código anterior (`git checkout <tag-anterior>` +
  `npm run authz:check` imprime `sobra en la base: <code>`), pero esa lista sirve
  para **planear la restauración**, no para borrar filas a mano.
- Las constraints que la release estrechó tienen su inverso documentado en el
  propio archivo de la migración (por ejemplo
  `20261214213000_shifts_closed_interval_exclusion`), pero aplicar ese inverso
  a mano deja el ledger mintiendo: la fila sigue aplicada mientras el esquema ya
  no coincide, y el siguiente `migrate deploy` no la vuelve a ejecutar.
- `npx prisma migrate resolve --rolled-back <migración>` solo sirve para una
  migración **fallida**, nunca para una aplicada con éxito.
- Borrar datos o permisos sin respaldo es irreversible y no queda auditado. Si
  de verdad hace falta una reversión parcial, se prepara como una migración
  compensatoria revisada, con su propio respaldo y ventana coordinada.

## Escrituras posteriores al snapshot

El snapshot es el estado del instante del `pg_dump`. Entre ese instante y la
reversión siempre pasa algo: el 409 de un reintento, una reserva de último
minuto, un cobro confirmado por webhook, el pase diario de suscripciones. Todo
eso **no está** en `pre-release.dump` y una restauración a ciegas lo borra sin
dejar rastro.

Antes de cambiar el tráfico:

1. **Medir el delta completo, no un conteo de altas.** Un
   `count(*) … where created_at > :instante` solo ve filas nuevas: no ve un
   `UPDATE` sobre una reserva, una suscripción o un cargo ya existentes, ni un
   `DELETE`, así que no prueba que la base esté igual que el snapshot. El delta
   se mide comparando **conjuntos de filas** —no timestamps— entre el snapshot
   ya restaurado en `reservas_rb_<AAAAMMDD>` y la base viva, tabla por tabla y
   en las dos direcciones. El guion recorre **todo** el esquema (no una lista
   fija), de modo que también ve tablas que solo existen en una de las dos
   versiones: una tabla nueva con filas es parada inmediata —salvo que esté en
   la lista blanca `ALLOW_LIVE_ONLY` de abajo, autorizada para una tabla
   concreta (ver «Reseñas de sede en una reversión»)—, y una tabla que solo
   tiene el snapshot se informa para clasificarla.

   ```bash
   #!/usr/bin/env bash
   # Delta snapshot <-> base viva. No imprime filas: solo conteos y el diff.
   set -euo pipefail

   SNAP_DB="reservas_rb_<AAAAMMDD>"    # base restaurada, vacía antes del pg_restore
   LIVE_DB="<base>"                    # base viva
   export PGHOST=<host> PGPORT=5432 PGUSER=<rol>
   export PGPASSFILE=<ruta fuera del repo>/pgpass    # 0600

   # -X: sin psqlrc; ON_ERROR_STOP: una consulta que falla aborta el guion.
   psqlq() { psql -X -v ON_ERROR_STOP=1 -q -At -d "$1" -c "$2"; }

   # Ficheros efímeros y privados; nada de datos en pantalla ni en el repo.
   umask 077
   TMP="$(mktemp -d)"; chmod 700 "$TMP"
   trap 'rm -rf "$TMP"' EXIT INT TERM

   list_tables() {
     psqlq "$1" "select table_name from information_schema.tables
                 where table_schema='public' and table_type='BASE TABLE'
                 order by 1"
   }
   list_tables "$SNAP_DB" > "$TMP/tables-snap"
   list_tables "$LIVE_DB" > "$TMP/tables-live"

   # Tablas presentes solo en una versión: parte del delta, no ruido.
   # LC_ALL=C: `comm` exige orden de bytes y el ORDER BY de la base usa la
   # colación del clúster; sin esto el resultado puede ser un error o basura.
   only_live=$(comm -13 <(LC_ALL=C sort "$TMP/tables-snap") <(LC_ALL=C sort "$TMP/tables-live"))
   only_snap=$(comm -23 <(LC_ALL=C sort "$TMP/tables-snap") <(LC_ALL=C sort "$TMP/tables-live"))
   # Excepción autorizada: tablas nuevas cuya única copia queda en
   # rollback-pre.dump y cuya pérdida de servicio durante la reversión se acepta
   # (por ahora solo establishment_reviews). Se listan separadas por espacios y
   # la decisión del dueño de la release se anota en el registro de la reversión.
   # Vacío = ninguna excepción: toda tabla nueva con filas detiene la reversión.
   ALLOW_LIVE_ONLY="${ALLOW_LIVE_ONLY:-}"
   for t in $only_live; do
     n=$(psqlq "$LIVE_DB" "select count(*) from public.\"$t\"")
     echo "TABLA SOLO EN VIVO: $t filas=$n"
     case " $ALLOW_LIVE_ONLY " in
       *" $t "*)
         echo "EXCEPCION AUTORIZADA: '$t' se conserva en rollback-pre.dump" \
              "y se reimporta al volver la imagen que la sirve"
         ;;
       *)
         # Tabla nueva CON datos: restaurar la borraría. Se detiene la reversión.
         [ "$n" -eq 0 ] || { echo "PARADA: '$t' solo existe en la base viva y tiene filas"; exit 3; }
         ;;
     esac
   done
   for t in $only_snap; do
     echo "TABLA SOLO EN EL SNAPSHOT: $t (la restauración la recrea; clasifíquese)"
   done

   delta=0
   while read -r t; do
     [ -n "$t" ] || continue
     # Columnas del SNAPSHOT: la base viva ya tiene las de la release nueva, que
     # la imagen anterior no conoce y que no se pueden comparar una a una.
     cols=$(psqlq "$SNAP_DB" "select string_agg(quote_ident(column_name), ',' order by ordinal_position)
                              from information_schema.columns
                              where table_schema='public' and table_name='$t'")
     [ -n "$cols" ] || { echo "PARADA: '$t' sin columnas legibles en el snapshot"; exit 4; }

     # Mismo orden en ambas salidas: el diff compara conjuntos, no el orden físico.
     psqlq "$SNAP_DB" "copy (select $cols from public.\"$t\" order by $cols) to stdout" \
       > "$TMP/snap-$t.tsv"
     psqlq "$LIVE_DB" "copy (select $cols from public.\"$t\" order by $cols) to stdout" \
       > "$TMP/live-$t.tsv"

     if ! diff -q "$TMP/snap-$t.tsv" "$TMP/live-$t.tsv" > /dev/null; then
       solo_live=$(comm -13 <(sort "$TMP/snap-$t.tsv") <(sort "$TMP/live-$t.tsv") | wc -l)
       solo_snap=$(comm -23 <(sort "$TMP/snap-$t.tsv") <(sort "$TMP/live-$t.tsv") | wc -l)
       echo "DELTA $t: snap=$(wc -l < "$TMP/snap-$t.tsv") vivo=$(wc -l < "$TMP/live-$t.tsv") solo_vivo=$solo_live solo_snap=$solo_snap"
       delta=1
     fi
   done < "$TMP/tables-snap"

   if [ "$delta" -eq 0 ]; then
     echo "DELTA VACIO (todas las tablas comparadas)"
   else
     echo "DELTA PRESENTE: clasifíquese antes de cambiar el tráfico"
   fi
   exit 0
   ```

   El guion cubre las tres formas de escribir y las tablas críticas del bloque:

   - **altas**: fila que solo está en la base viva (se perdería al restaurar);
   - **modificaciones**: mismo id con fila distinta. Aquí caen los cambios de
     `subscriptions` (plan, estado, periodicidad, precio, fechas del ciclo,
     `next_charge_at`, `auto_renew`, `cancel_at_period_end`), de
     `subscription_periods` / `subscription_charges` (estado, sesión,
     referencia, importe), de `subscription_quotes` (cuotas de ascenso
     cotizadas o consumidas) y de `subscription_consents` (consentimiento de
     cobro automático: revocarlo o restaurarlo cambia lo que se puede cobrar),
     además de cualquier `UPDATE` sobre reservas, pagos y sedes;
   - **borrados**: fila que solo está en el snapshot y que la restauración
     resucitaría.

   Los eventos (`subscription_events`, `auth_events`) se comparan igual aunque
   solo crezcan: son la traza de lo que pasó y que la restauración los haga
   desaparecer es un hallazgo, no ruido.

   Sin salida silenciosa: cualquier consulta que falle aborta el guion
   (`ON_ERROR_STOP=1` con `set -e`), y un `diff` distinto de cero marca delta.
   No hay rama que convierta un error en "cero". Las salidas por tabla viven en
   el directorio efímero 0700 con ficheros 0600 y se borran con el `trap`; en
   pantalla solo hay conteos, nunca contenido de filas. Un delta vacío solo vale
   cuando todas las tablas se compararon y coincidieron. La única forma de
   seguir tras la parada es la lista blanca `ALLOW_LIVE_ONLY`: se pasa por
   entorno, tabla a tabla y con decisión del dueño de la release; la tabla
   excluida no está en el snapshot, así que no entra en el diff y su
   continuidad se verifica aparte (ver «Reseñas de sede en una reversión»).

2. **Clasificar el delta.** Escrituras de negocio (reservas, cobros, cargos ya
   cobrados) no se pueden descartar: se pierden ingresos y se rompe la
   conciliación con DaviPay. Escrituras derivadas (un `auth_events` de una
   sesión, un `notification_pushes` en `pending`) se pueden rehacer. Un
   `UPDATE` cuenta como escritura de negocio igual que un alta: revertir el
   estado de una suscripción o de un cargo es tan destructivo como perderlo.
3. **Decidir con el dueño de la release**, con los números delante:
   - delta vacío → restaurar y seguir;
   - delta solo de datos rehacibles → restaurar y regenerarlos por la vía
     normal (API o `subscriptions:daily`), nunca con `INSERT` a mano;
   - delta con dinero o compromisos → **no revertir a ciegas**: se reinyectan
     en la base restaurada desde `rollback-pre.dump` las filas afectadas, se
     reconcilian contra DaviPay y se verifica antes de abrir el tráfico; si no
     hay forma segura de hacerlo, se pasa a arreglo hacia adelante.

Nunca se "recupera" el delta copiando filas nuevas sobre el esquema viejo sin
comprobar que la imagen anterior las entiende (`authz:check` y el propio
arranque lo detectan, pero un campo nuevo se pierde en silencio en el mapeo).

## Reseñas de sede en una reversión

La release de reseñas (`20261227120000_establishment_reviews`) crea
`establishment_reviews`, una tabla que la imagen anterior **no conoce y no
sirve**: no hay contrato de lectura ni de escritura de reseñas en la versión
previa. Por eso, si la release ya recibió reseñas:

- el snapshot previo no trae la tabla y la imagen anterior no puede publicarlas;
- la restauración **no las pierde**: el comparador del delta las muestra como
  `TABLA SOLO EN VIVO: establishment_reviews filas=N` y, con `N > 0`, **detiene
  la reversión** antes de cambiar el tráfico (parada deliberada para no
  descartar datos); las filas siguen en la base viva y en `rollback-pre.dump`;
- para seguir con la reversión sin perder ese respaldo hay que **autorizar la
  excepción solo para esa tabla** (`ALLOW_LIVE_ONLY=establishment_reviews`): el
  comparador la informa con su conteo, sigue comparando el resto del delta y la
  decisión queda anotada en el registro de la reversión. Sin esa autorización
  del dueño de la release, la parada se respeta;
- revertir deja las reseñas sin servicio mientras dure la reversión, porque la
  imagen anterior no tiene el contrato. Si deben seguir públicas sin
  interrupción, no hay reversión: se corrige hacia adelante (ver «Cuándo no
  revertir: arreglo hacia adelante»).

La continuidad de esas reseñas es **preservarlas en el respaldo y reimportarlas
cuando vuelva a desplegarse una imagen que las sirva**, nunca reconstruirlas ni
editarlas a mano.

### Procedimiento de continuidad

```bash
# 1. Antes de nada: el respaldo de la base viva ya tomado en la reversión
#    (rollback-pre.dump) es la única copia de las reseñas. Se guarda junto al
#    pre-release.dump y no se sobrescribe: es el origen de la reimportación.
ls -l rollback-pre.dump

# 2. El comparador del delta se detiene con `exit 3` en cuanto encuentra
#    `TABLA SOLO EN VIVO: establishment_reviews filas=N` con N > 0, antes de
#    comparar el resto de tablas: la reversión NO sigue sola. Se autoriza la
#    excepción solo para esa tabla y se repite el comparador (el guion de
#    «Escrituras posteriores al snapshot», guardado fuera del repo, 0700):
ALLOW_LIVE_ONLY=establishment_reviews bash ./delta-snapshot.sh
#    La excepción no borra ni modifica datos ni el respaldo: la tabla se sigue
#    informando con su conteo y las demás tablas se comparan y concilian igual;
#    se anota en el registro qué tabla se excluyó, con qué conteo y quién lo
#    autorizó. Con el resto del delta clasificado y decidido, se verifica con la
#    imagen anterior la MISMA base ya restaurada y conciliada
#    (reservas_rb_<AAAAMMDD>, la que comparó el guion) y es la que pasa a servir
#    la aplicación, repuntando DATABASE_URL o renombrando las bases: no se
#    restaura el snapshot otra vez, porque se perderían las filas del delta
#    reinyectadas y conciliadas allí. establishment_reviews no existe en esa
#    base y la imagen anterior arranca sin ella (no hay códigos de permisos de
#    reseñas en el catálogo), así que `authz:check` y el preflight no cambian.

# 3. La reimportación SOLO aplica si se restauró el snapshot: la base que sirve
#    la aplicación (<base_servida>) tiene el ledger del snapshot, así que el
#    `prisma migrate deploy` de la imagen que vuelve a servir reseñas recrea la
#    tabla VACÍA. Con un arreglo hacia adelante SIN restauración no se reimporta
#    nada: la migración sigue aplicada y las reseñas siguen en la tabla.
#    Confirmar primero que la tabla está vacía en la base que sirve:
psql -X -v ON_ERROR_STOP=1 -d "<base_servida>" -Atc \
  "select count(*) from establishment_reviews"      # debe salir 0; si no, PARAR
#    Recién entonces, con el tráfico aún cerrado, se reinyectan SOLO los datos:
#    --data-only no toca el esquema, --single-transaction + --exit-on-error
#    dejan la tabla vacía si una referencia no existe (nada a medias).
pg_restore \
  --dbname="host=<host> port=5432 user=<rol> dbname=<base_servida>" \
  --data-only --table=establishment_reviews \
  --single-transaction --exit-on-error --no-owner --no-privileges \
  rollback-pre.dump

# 4. Verificar antes de abrir tráfico, contra esa misma base que sirve: el
#    conteo debe igualar al de las reseñas de rollback-pre.dump (su origen) y
#    ningún autor o sede puede quedar ausente (las FK son ON DELETE CASCADE).
psql -X -v ON_ERROR_STOP=1 -d "<base_servida>" -Atc \
  "select count(*) from establishment_reviews"
psql -X -v ON_ERROR_STOP=1 -d "<base_servida>" -Atc \
  "select count(*) from establishment_reviews r
           left join establishments e on e.id = r.establishment_id
           left join users u on u.id = r.author_id
           where e.id is null or u.id is null"                  # debe salir 0
```

En los pasos 3 y 4, `<base_servida>` es la base contra la que arranca la
aplicación: `reservas_rb_<AAAAMMDD>` si se repuntó `DATABASE_URL`, o `<base>` si
se renombraron ambas bases. Nunca la que quedó como `<base>_rollback`, que ya
tiene las reseñas de `rollback-pre.dump` y haría chocar la reimportación por
clave. El `-d "<base_servida>"` es explícito por lo mismo que `--dbname` en la
restauración: sin él `psql` cae en `PGDATABASE`, que es la base viva.

La base restaurada que compara el guion del delta es la misma que se concilia y
la que recibe el tráfico: las filas de negocio del delta que se conservan se
reinyectan en `reservas_rb_<AAAAMMDD>`, se reconcilian contra DaviPay, se
verifica esa base con la imagen anterior y se pone a servir (repuntando
`DATABASE_URL` o renombrando las bases). No se restaura el snapshot otra vez
después de conciliar: se descartarían las filas conciliadas. La parada `exit 3`
por `establishment_reviews` no se levanta borrando la tabla: se autoriza con
`ALLOW_LIVE_ONLY=establishment_reviews` y queda registrada.

Si el paso 3 aborta por una clave foránea, la transacción deja la tabla vacía:
hay reseñas cuyo autor o sede solo existen en la base posterior al snapshot (se
dieron de alta en el delta). Esas filas no se reasignan ni se inventan: se
listan desde una base de trabajo restaurada con `rollback-pre.dump`, se
clasifican con el dueño de la release y se conservan en el respaldo para
conciliarlas cuando existan de nuevo sus referencias.

Lo que **no** se hace en esta vía: insertar reseñas a mano en la base restaurada
mientras sirve la imagen anterior (no las lee nadie y quedan fuera de la
auditoría del respaldo), ni forzar el comparador del delta con un `DELETE` en
`establishment_reviews` para que la restauración continúe: la única forma
autorizada de seguir es la excepción `ALLOW_LIVE_ONLY=establishment_reviews` del
paso 2, que no toca datos y deja constancia de la decisión. Si de verdad se
acepta perder el servicio de reseñas durante la reversión, se documenta la
pérdida y las filas quedan igualmente en `rollback-pre.dump`.

## Conciliación con DaviPay y avisos externos

La base y el proveedor de pagos no vuelven atrás juntos: DaviPay conserva las
sesiones y cargos que abrió la imagen nueva, aunque la base restaurada no los
conozca. Después de restaurar y antes de dar la reversión por buena:

- **Cargos y sesiones.** Comparar `card_payments` y `subscription_charges`
  (por `reference`, la que el proveedor ya conoce) contra el estado en DaviPay:
  cargos que el proveedor tiene como pagados y la base restaurada no → hay que
  registrarlos o reembolsarlos, no ignorarlos; cargos que la base da por
  pendientes con sesión cerrada en el proveedor → cierre explícito.
- **Webhooks en vuelo.** DaviPay reintenta `POST /webhooks/davipay` y
  `POST /webhooks/davipay/subscriptions`. Tras la reversión pueden llegar
  eventos de referencias que la base restaurada no tiene: se registran y se
  investigan contra el proveedor; no se crean cargos nuevos a mano desde un
  webhook huérfano. Los eventos ya aplicados deben ser idempotentes: un
  reintento no puede duplicar cargos ni períodos.
- **Reservas con hold.** Los holds de tarjeta que quedaron bloqueando franja
  mientras su pago se confirmaba fuera se liberan o confirman según lo que diga
  el proveedor, no según el estado de la base restaurada.
- **Avisos ya enviados.** Un correo o un push enviado no se puede desenviar:
  `notification_pushes.sent_at` y el transporte de correo ya salieron. Si la
  reversión deja datos distintos de los que el aviso anunciaba, se manda un
  aviso de corrección y se respeta `dedupe_key` para no duplicar el original al
  reprocesar.
- **Cierres y liquidaciones.** Si la release tocó cierres de día o
  liquidaciones, se contrastan contra el extracto de DaviPay antes de reabrir
  el tráfico; un cierre restaurado a un estado anterior se vuelve a correr, no
  se edita.

## Cuándo no revertir: arreglo hacia adelante

La reversión no es la opción por defecto. Se descarta —y se arregla hacia
adelante con una migración compensatoria revisada y su propia ventana— cuando:

- el delta de escrituras posteriores al snapshot es grande o contiene dinero, y
  reinyectarlo sería más arriesgado que corregir;
- las migraciones son aditivas y compatibles hacia atrás: la imagen nueva puede
  seguir sirviendo mientras se publica el arreglo, sin volver al esquema viejo;
- el defecto no corrompe datos: es de comportamiento (un cálculo, un estado que
  no avanza, una validación de más) y se corrige con código o con un `UPDATE`
  acotado dentro de una migración compensatoria;
- hay procesos externos a medias que solo la imagen nueva sabe cerrar
  (suscripciones, ascensos, intentos de cobro), y bajarla dejaría cargos
  abiertos en DaviPay;
- el preflight de autorización rechaza la imagen anterior aunque se restaure el
  esquema, o la ventana de indisponibilidad no es aceptable para el negocio.

Se revierte, en cambio, cuando la imagen nueva escribió datos que la anterior
no puede leer, cuando el defecto toca dinero o permisos y la corrección no cabe
en una migración compensatoria segura, o cuando el respaldo y el delta están
controlados y la ventana ya está acordada.

## Checklist de verificación post-reversión

Sobre la base restaurada, **antes** de cambiar el tráfico:

```bash
# Ledger íntegro: ninguna migración a medias en el snapshot restaurado
psql -Atc "select count(*) from _prisma_migrations
            where finished_at is null and rolled_back_at is null"   # 0
# Conteos clave contra el snapshot (permisos, sedes, reservas, cargos)
psql -Atc "select count(*) from permissions"
```

Y ya con la imagen anterior sirviendo:

```bash
npm run authz:check          # debe salir 0 con el código de la imagen EN PRODUCCIÓN
curl -fsS "$API/health/ready"            # base y PDP en verde
npm run db:verify-constraints            # constraints e índices del esquema vigente
```

Y una prueba funcional por rol: iniciar sesión, abrir una ruta con
`@RequiresCapability` (por ejemplo lanzar una convocatoria) y confirmar que un
permiso retirado responde 403 en lugar de 500.
