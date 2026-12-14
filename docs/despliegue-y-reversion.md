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
docker run --rm --env-file <entorno-de-la-release> <imagen-nueva> \
  node -e "require('./dist/config/env').validateEnv(process.env)"
# exit 1 → falta DAVIPAY_VALIDATION_BASE_URL o no es un origen https limpio.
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
#    El destino va SIEMPRE en `--dbname` explícito: más arriba quedó exportado
#    PGDATABASE=<base>, que es la base VIVA, y un `pg_restore` sin destino
#    escribe justo ahí. La contraseña va por PGPASSFILE, nunca en la URI.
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
docker run --rm --env-file <entorno-anterior-con-DATABASE_URL-restaurada> \
  <imagen-anterior> npm run authz:check
docker run --rm --env-file <entorno-anterior-con-DATABASE_URL-restaurada> \
  <imagen-anterior> npm run db:verify-constraints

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

`--dbname` es, además, la única forma segura de apuntar a la base nueva: heredar
`PGDATABASE` (o no pasar destino) restaura sobre producción. Las herramientas de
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
   en las dos direcciones:

   ```bash
   for t in bookings booking_payments registration_payments credit_payments \
            subscriptions subscription_periods subscription_charges \
            subscription_events notification_pushes auth_events establishments; do
     # Columnas del SNAPSHOT: la base viva ya tiene las de la release nueva, que
     # la imagen anterior no conoce y que no se pueden comparar una a una.
     cols=$(psql -d reservas_rb_<AAAAMMDD> -Atc "select string_agg(quote_ident(column_name), ',' order by ordinal_position)
              from information_schema.columns
              where table_schema='public' and table_name='$t'")
     psql -d reservas_rb_<AAAAMMDD> -Atc "copy (select $cols from public.$t order by 1) to stdout" > snap-$t.tsv
     psql -d <base>            -Atc "copy (select $cols from public.$t order by 1) to stdout" > live-$t.tsv
     diff -q snap-$t.tsv live-$t.tsv >/dev/null || echo "DELTA en $t"
   done
   ```

   La comparación cubre las tres formas de escribir:

   - **altas**: fila que solo está en la base viva (se perdería al restaurar);
   - **modificaciones**: mismo id con fila distinta. Aquí caen los cambios de
     `subscriptions` (plan, estado, periodicidad, precio, fechas del ciclo,
     `next_charge_at`, `auto_renew`, `cancel_at_period_end`, consentimiento de
     cobro) y de `subscription_periods` / `subscription_charges` (estado,
     sesión, referencia, importe), y cualquier `UPDATE` sobre reservas, pagos y
     sedes;
   - **borrados**: fila que solo está en el snapshot y que la restauración
     resucitaría.

   Los eventos (`subscription_events`, `auth_events`) se comparan igual aunque
   solo crezcan: son la traza de lo que pasó y que la restauración los haga
   desaparecer es un hallazgo, no ruido.

   Si alguna tabla de la lista no se pudo comparar —el dump no restauró, falta
   una columna, `psql` falló— el delta **está incompleto**: no se lee como cero
   ni se sigue con la reversión. Un delta vacío solo vale cuando todas las
   tablas se compararon y coincidieron.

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
