# Activación de la caja de turnos

La API y el portal deben actualizarse en una misma ventana. El cliente anterior
omite el conteo y la API anterior rechaza el campo nuevo. El valor cero significa
que se contó la caja y estaba vacía. Nunca completar un conteo omitido con cero.

1. Preparar primero la API y el portal de recuperación de la siguiente sección.
   Antes de migrar, comprobar el estado de Prisma y el volumen de
   `shifts` y `shift_closes`. Estas migraciones sustituyen las versiones
   preliminares del PR. Si se aplicaron esas versiones en un entorno de prueba,
   revisar su historial antes de actualizarlo. Los ceros de esa versión por sí
   solos no permiten identificar qué cierres tenían un conteo real.
2. Suspender aperturas y reaperturas. Conciliar el efectivo y cerrar **todos**
   los turnos con la versión anterior. Pausar los cierres de día y verificar
   que `SELECT count(*) FROM shifts WHERE status = 'open'` devuelva cero.
   Si hay turnos abiertos, posponer la migración. La migración comprueba
   de nuevo bajo bloqueo y aborta sin convertir fondos desconocidos en cero.
   Si abortó, comprobar la reversión de la transacción y resolver la migración
   fallida como revertida en Prisma antes de reintentar.
   El script y la primera migración comprueban las ventas históricas de
   efectivo y su suma con los ajustes en precisión decimal antes de convertir
   a BIGINT. Si fallan, detener el despliegue y revisar los importes contra
   los comprobantes de la sede. No truncar los importes. Si son correctos,
   ampliar la capacidad de almacenamiento antes de reintentar.
   Antes de iniciar el despliegue detener también los procesos de escritura
   y preparar la copia de recuperación descrita abajo. Si falla, cancelar.
3. Aplicar las migraciones antes de reconciliar permisos y actualizar la API.
   La base exige que cada nuevo cierre incluya `shift_total_minor`. Una imagen
   antigua que intente guardar la foto sin ese dato revierte la transacción
   completa, incluso si el personal ya recibió el permiso de cierre.
4. Publicar el cliente compatible con el contrato de caja de abajo y recargar
   las sesiones abiertas. En una sede de prueba verificar que un cierre sin
   conteo falla sin cerrar el turno y que el personal puede declarar un
   conteo explícito y otra persona autorizada puede confirmar el cierre. Verificar la diferencia y los retiros antes de reanudar.
5. Antes de reanudar las escrituras conservar por identificador inmutable las
   imágenes y el portal verificados con este esquema. Registrar el momento
   de la reapertura del servicio y la versión desplegada.

## Recuperar la caja sin descartar escrituras

Antes de fusionar en develop, ensayar en un entorno aislado una versión de
reserva de la API distinta de la candidata y un portal compatible. Ambos
deben funcionar con la base migrada y las políticas Cerbos de destino. En el
primer despliegue preparar esa versión sobre el nuevo contrato antes de abrir
la caja al tráfico. Si aún no existe, posponer el despliegue. No usar una
segunda etiqueta de la misma imagen ni el portal anterior sin adaptar.

Ensayar apertura, retiro, cierre y reapertura con los permisos de dueño y
personal. Simular un fallo tras registrar un retiro y comprobar que se
conservan su identificador, su versión y el rechazo del reintento duplicado
como nueva escritura. Registrar los dos identificadores de imagen ensayados.
Transferir esas imágenes al host de destino y conservar también una copia
externa. Desde el directorio de Compose, con el script de este commit, ejecutar

```bash
bash api/scripts/ops/shift-recovery-pair.sh pin "$API_VERIFICADA" "$PORTAL_VERIFICADO"
bash api/scripts/ops/shift-recovery-pair.sh check "$API_CANDIDATA"
```

En la primera instalación se pueden copiar los archivos antes de fusionar.
Conservar las rutas relativas de `scripts/ops/shift-recovery-pair.sh` y
`scripts/ci/check-password-reader.cjs` de esta versión. En ambos modos, cada
fijación, comprobación y restauración prueba que la API de reserva, por su ID,
lee credenciales históricas y `exact$`, guarda las nuevas con `exact$` sin
aceptar variantes normalizadas de las nuevas. La comprobación previa también
prueba la imagen candidata. La prueba usa datos sintéticos en un contenedor
aislado sin red ni secretos. Si falla o falta el lector, conservar la pausa y
construir otra imagen compatible. Una versión antigua solo sirve si incorpora
el lector compatible, conserva el escritor exacto y supera el ensayo. Las
variables identifican imágenes Docker locales. El comando
`pin` conserva ambas imágenes con etiquetas propias y guarda sus IDs en
`.shift-recovery-pair`. No cambiarlos durante un despliegue. El control previo
comprueba los IDs y compara esquema y migraciones de Prisma antes de migrar.
El portal activo debe usar la misma imagen que el portal ensayado o una imagen
con la etiqueta `org.global-sportt.shift-contract=cash-v1` emitida tras las
pruebas del contrato; la pareja fijada se conserva para la emergencia. Detener
el tráfico hasta verificar el contrato de cierre con la API candidata.
Una pestaña con código anterior requiere recargar el portal.
El script rechaza imágenes anteriores a la migración de saldos ampliados.
En el ensayo comprobar un cierre con diferencia superior a BIGINT en el detalle
y el historial tras la restauración. Si falla, conservar la base y preparar una
imagen compatible. No usar versiones intermedias con saldos BIGINT obligatorios.
La recuperación manual solo admite la versión previa a la introducción de caja,
que no consulta estos campos. Verificar los saldos por SQL en ese caso.
El control y la restauración exigen que `node.environment.DATABASE_URL`
esté definida. La configuración efectiva de `node` debe coincidir con la de
recuperación salvo la imagen, el punto de entrada y el comando de arranque.
Si solo se define en un override, alinear la configuración base mediante el
mismo secreto antes de reintentar. No imprimir la URL ni añadirla al repositorio.
La verificación de las imágenes no acredita por sí sola que el portal sea compatible. Renovar las imágenes
ensayadas cuando cambien el esquema, el contrato o las políticas.

Si falla el reemplazo de la API o su chequeo de salud, el flujo de desarrollo
intenta restaurar los dos servicios. Ante un fallo posterior, detener el
tráfico y los trabajos de escritura y ejecutar desde el mismo directorio

```bash
bash api/scripts/ops/shift-recovery-pair.sh restore
```

Este comando consulta el estado de Prisma (con la imagen objetivo cuando la
reserva conserva un esquema anterior) y recrea solo node y site sin aplicar
migraciones ni cambiar DATABASE_URL. Si falla, mantener la pausa.
La automatización de la pareja y la aceptación del portal activo por la
etiqueta `org.global-sportt.shift-contract=cash-v1` están en
`docs/recuperacion-dev-automatica.md`; el portal fijado para la emergencia y
las rutas Compose se conservan siempre.
Validar ambos servicios y los retiros ya confirmados antes de habilitar el
tráfico. El reemplazo usa un archivo Compose temporal. Durante la recuperación
no ejecutar otro despliegue ni un `compose up` general hasta corregir la versión
activa y alinear las imágenes de Compose con la versión elegida.

## Despliegue y recuperación sin portal activo

Si el servicio site está ausente o detenido, cerrar el acceso al portal
(incluidos proxies o instalaciones externas) y aislar los escritores.
Desde el proyecto de Compose con la API de reserva ensayada, ejecutar

```bash
bash api/scripts/ops/shift-recovery-pair.sh pin-api "$API_VERIFICADA"
bash api/scripts/ops/shift-recovery-pair.sh check-api "$API_CANDIDATA"
```

Usar la ejecución manual de Deploy dev con `api_only` activado. La ejecución
automática conserva el despliegue en pareja. El modo individual usa el
manifiesto separado `.shift-recovery-api` y comprueba la configuración de
node y la ausencia de un portal activo en el proyecto. Si falla, el flujo
intenta restaurar solo node. Para repetir la restauración manualmente usar
`bash api/scripts/ops/shift-recovery-pair.sh restore-api`. Verificar permisos,
datos e imagen del portal compatible antes de habilitar tráfico.

## Recuperar el contrato anterior en la misma base migrada

Si falla la pareja compatible, se puede habilitar temporalmente el contrato
previo en la base actual, incluso después de recibir escrituras. Esta vía es
manual y requiere la base completamente migrada. Mantener la copia de seguridad.
El modo anterior carece de retiros y arqueos independientes. Habilitarlo solo
para operar con fondo cero y conciliación manual. Si se necesita operar sobre
turnos ya abiertos con la versión nueva, usar la pareja compatible o el
procedimiento de cierre individual del paso 4.

1. Pausar el tráfico, los trabajos y todos los escritores. Conservar los scripts
   de este commit fuera del directorio que se va a revertir. Registrar las sedes
   con turnos abiertos y mantenerlas fuera del tráfico general hasta terminar
   el paso 4. No reabrir ni reasignar turnos preexistentes.
   Desde la raíz de la versión nueva, guardar los tres scripts SQL, el verificador
   y su prueba. Seleccionar una imagen que mantenga el contrato de caja anterior
   e incluya el lector actual de contraseñas. Exportar su referencia local como
   `API_ANTERIOR`. Verificarla antes de cambiar la base y registrar la
   ruta absoluta impresa para volver a exportar `RECOVERY_DIR` si cambia la sesión.

   ```bash
   RECOVERY_DIR=$(mktemp -d "$HOME/shift-recovery.XXXXXXXX") || exit 1
   export RECOVERY_DIR
   mkdir -p "$RECOVERY_DIR"/{ops,ci} || exit 1
   cp scripts/ops/shift-recovery-pair.sh "$RECOVERY_DIR/ops/" || exit 1
   cp scripts/ci/check-password-reader.cjs "$RECOVERY_DIR/ci/" || exit 1
   bash "$RECOVERY_DIR/ops/shift-recovery-pair.sh" check-reader "${API_ANTERIOR:?}" > "$RECOVERY_DIR/api.id" || exit 1
   cp scripts/ops/{enable-legacy-shifts,disable-legacy-shifts,approve-legacy-close}.sql "$RECOVERY_DIR/" || exit 1
   printf '%s\n' "$RECOVERY_DIR"
   ```

2. Con el propietario de las tablas, permiso CREATE en la base y las variables de conexión
   apuntando a la base migrada, ejecutar

   ```bash
   psql -X -v ON_ERROR_STOP=1 -f "${RECOVERY_DIR:?}/enable-legacy-shifts.sql"
   ```

   El script instala los controles en una transacción. Si falla, mantener la
   pausa. El permiso `plan:read` y sus asignaciones quedan temporalmente fuera
   del catálogo, guardados en el esquema `shift_legacy_backup`. Conservarlo
   hasta terminar y evitar cambios de grupos o permisos durante la ventana.
   La API anterior devuelve 409 `SLOT_TAKEN` si se intenta registrar una
   reserva en efectivo en un turno cerrado. No repetir el cobro. La versión
   anterior propone horarios por ocupación sin consultar la caja. Durante
   la recuperación bloquear las altas públicas de reservas en efectivo y
   verificar el turno abierto antes de ofrecer otra franja manualmente.
   Solo las aperturas de esta ventana reciben la marca temporal
   `legacy_recovery`. Los cierres suman las ventas y los ajustes de efectivo
   al confirmar la transacción. El conteo y la diferencia permanecen nulos.
3. Restaurar las imágenes anteriores verificadas de API y portal junto con
   sus políticas Cerbos, sin ejecutar migraciones ni cambiar de base. Fijar la
   API por el ID guardado en `$RECOVERY_DIR/api.id` con la entrada directa
   `node dist/main.js`. Desde el proyecto de Compose, antes de abrir tráfico,
   comprobar tanto el ID como el lector de la imagen realmente iniciada.

   ```bash
   node_id=$(docker compose ps -q node) || exit 1
   running=$(docker inspect -f '{{.Image}}' "${node_id:?}") || exit 1
   test "$running" = "$(cat "${RECOVERY_DIR:?}/api.id")" || exit 1
   bash "$RECOVERY_DIR/ops/shift-recovery-pair.sh" check-reader "$running" || exit 1
   ```

   Si el lector falla o el ID difiere, mantener detenidos el tráfico y las
   escrituras. No sustituir las contraseñas ni volver a una copia que pierda
   operaciones. Preparar una imagen que conserve el contrato de caja anterior
   e incluya el lector actual de contraseñas, como exige el paso 1. Exportar
   su referencia local como `API_COMPATIBLE`, comprobar el lector y guardar su
   ID antes de arrancar la API:

   ```bash
   api_id=$(bash "$RECOVERY_DIR/ops/shift-recovery-pair.sh" check-reader "${API_COMPATIBLE:?}") || exit 1
   printf '%s\n' "$api_id" > "$RECOVERY_DIR/api.id"
   ```

   Iniciar `node` con ese ID y repetir las comprobaciones de ID y lector
   anteriores. No reemplazar `api.id` por un ID sin comprobar el lector ni
   modificar `.shift-recovery-pair` ni el par fijado. Una vez confirmada,
   ejecutar
   `npm run authz:reconcile` y `npm run authz:check` de esa versión. Comprobar
   que el personal no pueda cerrar, que el dueño pueda abrir y cerrar un
   turno de prueba y que se conserven los movimientos previos. Si alguna
   verificación falla, mantener la pausa.
4. Para cerrar un turno preexistente, mantener detenidos los movimientos de
   la sede. Consultar `id`, `establishment_id` y `opening_version` de la fila
   abierta en `public.shifts`. El dueño autorizado debe contar físicamente
   el efectivo antes de consultar el saldo. Si existe una declaración previa,
   el verificador debe ser otra persona. Registrar la intervención y usar el
   UUID de la cuenta que confirmará el cierre. Como propietario del esquema,
   con esas variables y el importe contado en unidades menores, ejecutar

   ```bash
   psql -X -v shift_id="${SHIFT_ID:?}" -v venue_id="${VENUE_ID:?}" \
     -v version="${OPENING_VERSION:?}" -v reviewer_id="${REVIEWER_ID:?}" \
     -v counted="${COUNTED_MINOR:?}" -f "${RECOVERY_DIR:?}/approve-legacy-close.sql"
   ```

   Permitir únicamente al verificador cerrar ese turno con la API anterior
   dentro de 15 minutos. Se conserva la declaración, se suman fondo y ventas
   en efectivo con sus ajustes y se descuentan los retiros. Verificar en
   `shift_closes` el conteo y la diferencia antes de devolver tráfico a la sede.
   La autorización se consume al confirmar. Ante un error, comprobar primero
   si existe la foto. Si sigue abierto, volver a contar antes de renovar.
   Para revocar, eliminar solo la fila del turno de
   `shift_legacy_backup.approved_close`. Los turnos sin autorización siguen
   protegidos y pueden retomarse con la pareja compatible.

5. Para volver a la versión nueva, cerrar todos los turnos marcados usando la
   API anterior. Pausar los escritores y ejecutar

   ```bash
   psql -X -v ON_ERROR_STOP=1 -f "${RECOVERY_DIR:?}/disable-legacy-shifts.sql"
   ```

   El script aborta si quedan aperturas de recuperación. Restaura
   el permiso y sus asignaciones a los grupos aún existentes y elimina el
   esquema auxiliar, los controles y la marca temporal. Conserva las fotos y los movimientos.
   Restaurar la pareja compatible y sus políticas, reconciliar y comprobar
   permisos y verificar la caja antes de reanudar. Los cierres sin conteo
   requieren verificar el fondo antes de una futura reapertura.

## Recuperación de la primera actualización

Preparar la copia **antes de fusionar** si la integración activa el despliegue.
Conservar las versiones previas del portal, la API y las políticas de Cerbos.
Reservar espacio para una copia completa y conservar un respaldo independiente.
Detener la API, los trabajos en segundo plano y los demás clientes de la base.
Usar una conexión administrativa directa a PostgreSQL con el propietario de
la base, permiso CREATEDB y acceso a la base postgres. Configurar PGHOST,
PGUSER y PGPASSFILE sin incluir secretos en el historial. Ejecutar desde el repo

```bash
PGDATABASE=reservas bash scripts/ops/prepare-shift-recovery.sh reservas_pre_caja
```

Sustituir ambos nombres por los del entorno. El script crea otra base en el
mismo servidor. Usa un nombre provisional y solo publica la copia con el
nombre solicitado tras verificar esquema y recuentos. Si falla, intenta retirar
solo la base provisional cuyo nombre y OID corresponden a esa ejecución.
Si hay conexiones abiertas, revisar el aviso de limpieza antes de reintentar.
El procedimiento operativo usa el esquema public. La migración de caja valida
las tablas del esquema activo de Prisma. PostgreSQL no copia los permisos de conexión de la base. Si el
usuario de la API es distinto del propietario, concederle CONNECT en la copia
y comprobar sus permisos con esa cuenta. Mantener bloqueado el tráfico y
desactivados los trabajos hasta decidir el corte. Ensayar las escrituras del
paso 4 en un entorno aislado, sin movimientos reales en producción.

- **Antes de recibir escrituras nuevas**, si el despliegue falla, detener
  todos los procesos del despliegue, incluida cualquier imagen restaurada
  automáticamente. Cambiar la base en DATABASE_URL de la API y de los
  trabajos a la copia verificada. Restaurar las políticas, API y portal
  previos. Verificar el historial de Prisma, los permisos y la apertura
  y cierre con el contrato anterior antes de reanudar. Conservar la base
  migrada aislada. Al reintentar, partir de la base que recibió las escrituras.
- **Después de recibir escrituras o ante cualquier duda**, no cambiar a la
  copia previa. Mantener la base migrada, pausar caja y desplegar el último
  conjunto compatible verificado o una corrección sobre el esquema actual.
  Como alternativa limitada, seguir el procedimiento manual del contrato anterior.
  Repetir el paso 4. El health check por sí solo no valida caja.

## Comprobaciones antes de levantar la pausa

- Confirmar que el host cuenta con Python 3 y Compose 2.24.4 o posterior
  para usar `!override`. Confirmar que el proxy público dirige el
  tráfico al único servicio `site` activo del proyecto de Compose. El script
  comprueba el identificador del contenedor, la configuración efectiva,
  los puertos y las redes. Verificar también la versión que responde en la URL
  pública. Una comprobación de Docker no certifica la ruta del proxy.
  Conservar `.shift-site-routes` junto al manifiesto. El chequeo inicial
  registra los puertos publicados por Docker, incluso los dinámicos. Si el
  portal queda detenido, repetir la restauración en el mismo proyecto con
  ese archivo y la misma configuración. Ante una recreación interrumpida,
  el reintento solo retira un sustituto sin iniciar si coinciden el ID original
  guardado, el nombre temporal, la imagen fijada y las etiquetas de Compose.
  Ante duplicados ambiguos, inspeccionar ambos antes de continuar.
  Si falta el contenedor o cambiaron
  las redes, mantener la pausa y revisar la configuración antes de continuar.
- El despliegue escribe el marcador antes de migrar. Si falta, no se ejecuta
  una restauración ni se informa que se recuperó la API. Si Prisma detecta
  una migración incompleta, mantener la pausa y revisar el estado de la base.
- Tanto al desplegar como al recuperar, ejecutar la reconciliación idempotente
  y comprobar los permisos de cierre y administración de cada sede. La imagen
  de reserva debe incluir la verificación por sede. Si se interrumpe a mitad
  del proceso, corregir el error y repetir la reconciliación y verificación
  completas. No basta con el chequeo de salud ni con probar una sola sede.

## Cinco riesgos operativos revisados

1. Después de la primera escritura nueva conservar la base actual y recuperar
   ambas imágenes compatibles. Volver a la copia anterior perdería movimientos.
2. Registrar y confirmar el retiro antes de entregar dinero. Si el resultado es
   ambiguo, detener la entrega y el cierre. Recuperar el movimiento con la
   misma clave y conciliar físicamente cualquier salida ya efectuada antes
   de confirmar el arqueo. La API desconoce las entregas sin registrar.
3. Los saldos y diferencias fuera de BIGINT se guardan en columnas
   NUMERIC(20,0) adicionales. Para informes usar COALESCE(expected_cash_wide,
   expected_cash_minor) y COALESCE(cash_difference_wide, cash_difference_minor).
   Conservar ambas columnas tras una reversión. Los retiros acumulados y el total de
   ajustes se validan individualmente contra el rango de BIGINT.
4. Las versiones mezcladas del portal y la API no admiten un cierre común.
   Mantener la ventana coordinada y recargar las sesiones antiguas.
5. Incluso sin escrituras nuevas, la API anterior no funciona sobre el esquema
   migrado. Para usarla sobre la misma base se requiere el modo manual
   de recuperación. Mantener detenidos los escritores durante el cambio.

## Contrato del portal

- Si una venta en efectivo coincide con el cierre, la primera operación en
  obtener el bloqueo del día tiene prioridad. Una venta posterior a la foto
  recibe 409 `SHIFT_ALREADY_CLOSED`. Verificar el turno antes de cobrar.
  Si la venta llega primero, actualizar el arqueo y contar de nuevo.
- Para cada retiro generar una clave aleatoria distinta antes del primer envío.
  Guardar y enviar en el cuerpo la `openingVersion` de la apertura original.
  Si el turno se reabrió, un retiro confirmado se recupera con los mismos
  datos. Un retiro pendiente sin confirmar devuelve 409 `SHIFT_OPENING_CHANGED`.
  Conciliar la salida física en la sede antes de iniciar otra operación.
  Conservar la clave junto con la operación pendiente y enviarla en `Idempotency-Key`
  (hasta 200 caracteres). Reutilizar la clave y los datos si se pierde la
  respuesta, incluso tras recargar. En el mismo turno y con la misma cuenta,
  el servidor devuelve el retiro original, incluso después del cierre.
  Cambiar los datos devuelve 409 `IDEMPOTENCY_KEY_REUSED`. Una clave ausente
  devuelve 400. No generar otra clave para el mismo movimiento.
- Al comenzar el conteo, guardar `openingVersion`, `cashSalesMinor` y
  `withdrawalsTotalMinor` de la misma respuesta del turno. Enviar esos campos
  al cerrar junto con `countedCashMinor`. Los dos totales son cadenas decimales.
  Ante 409 `SHIFT_CASH_CHANGED` o `SHIFT_OPENING_CHANGED`, actualizar el turno
  y volver a contar. Nunca sustituir los valores en un envío pendiente.
  Si un agregado excede BIGINT, el cierre devuelve 400 y el turno sigue abierto.

  El conteo admite números JSON enteros de 0 a 9007199254740991 o cadenas
  decimales de 0 a 9223372036854775807 sin signo, exponentes ni ceros
  iniciales. Para cifras grandes conservar la cadena exacta desde el input.
- Para reasignar enviar la `openingVersion` original. Cada reapertura,
  cambio de responsable o movimiento de efectivo en reservas incrementa
  la versión (aunque el saldo vuelva al valor inicial) e invalida conteos, retiros
  pendientes y reasignaciones anteriores, aunque vuelva el mismo responsable. Recargar y confirmar la selección de nuevo.
- En `POST /close`, el personal asignado declara el efectivo y recibe 202
  con el turno abierto y un `pendingCashCountId`, incluso si el saldo cuadra.
  Otro empleado sin permisos de administración recibe 403 `SHIFT_NOT_RESPONSIBLE`.
  El dueño o administrador debe contar por separado y enviar el identificador
  en `cashCountId` junto con su propio conteo. Con una declaración pendiente
  se prohíbe verificar el propio conteo. El 200 confirma el cierre y conserva
  ambos importes en `declaredCashMinor` y `countedCashMinor`. Sin declaración
  pendiente, el administrador puede cerrar directamente.
  Un retiro, una reasignación o un cambio del efectivo por reservas invalida
  la declaración. Seleccionar al responsable actual devuelve 409
  `SHIFT_RESPONSIBLE_UNCHANGED` y conserva el conteo sin registrar un cambio.
  Para reemplazar una declaración vigente, enviar su identificador en
  `cashCountId`. Tras una invalidación o un 409 `SHIFT_COUNT_CHANGED`, recargar
  el turno y volver a contar. Si `pendingCashCountId` es nulo, enviar el nuevo
  conteo sin `cashCountId`. Si hay una declaración nueva, revisarla antes
  de usar su identificador. Para registrar un retiro o incluir
  ajustes se requieren `shift:close` y `establishment:update` en la sede.
  El dueño o la plataforma debe comprobar la entrega y registrar el retiro.
  El portal debe ocultar el registro al personal sin ese permiso. Un intento sin permiso devuelve 403.
- En cada reapertura enviar `closeId` con el UUID del cierre seleccionado,
  también al reintentar. Ante 409 `SHIFT_CLOSE_CHANGED`, recargar el historial
  y pedir una nueva selección. Nunca sustituir el UUID automáticamente.
- El retiro que excedería el límite acumulado devuelve 409
  `SHIFT_WITHDRAWAL_LIMIT`. Para reabrir un cierre sin conteo histórico se debe
  documentar el fondo de apertura contrastado con los comprobantes y enviarlo
  en `verifiedOpeningCashMinor` como entero, incluso cuando sea cero. Sin ese
  dato la API devuelve 409 `SHIFT_HISTORICAL_CLOSE`. La foto anterior conserva
  los importes originales y registra por separado el fondo verificado, la
  fecha y quién reabrió. Un cierre con conteo no permite cambiar su fondo.

Los cierres históricos devuelven `null` para el conteo y la diferencia.
El listado y el detalle de planes comerciales en `/subscriptions/plans`
requieren `plan:read`. Publicar la política de Cerbos y reconciliar los grupos
antes de habilitar estas rutas. El grupo global de jugadores recibe lectura
sin exigir una membresía de sede. La administración sigue reservada a
`plan:manage`. El catálogo público mantiene su acceso sin sesión.

Para consultar un plan por cualquier identificador, incluido `capabilities`,
usar `GET /admin/plans/by-id/:planId`. La ruta `GET /admin/plans/capabilities`
sigue devolviendo el catálogo.
