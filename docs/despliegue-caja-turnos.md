# Activación de la caja de turnos

La API y el portal deben actualizarse en una misma ventana. El cliente anterior
omite el conteo y la API anterior rechaza el campo nuevo. El valor cero significa
que se contó la caja y estaba vacía. Nunca completar un conteo omitido con cero.

1. Antes de migrar, comprobar el estado de Prisma y el volumen de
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
   conteo falla sin cerrar el turno y que el personal puede cerrar con un
   conteo explícito. Verificar la diferencia y los retiros antes de reanudar.
5. Antes de reanudar las escrituras conservar por identificador inmutable las
   imágenes y el portal verificados con este esquema. Registrar el momento
   de la reapertura del servicio y la versión desplegada.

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
mismo servidor, sin reemplazar el origen, y verifica el esquema anterior y los
recuentos. PostgreSQL no copia los permisos de conexión de la base. Si el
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
  Repetir el paso 4. El health check por sí solo no valida caja.

## Contrato del portal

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

- El personal puede cerrar sin ajustes. Para incluir ajustes se requiere
  `establishment:update` en la sede. Un intento sin permiso devuelve 403.
- El retiro que excedería el límite acumulado devuelve 409
  `SHIFT_WITHDRAWAL_LIMIT`. Para reabrir un cierre sin conteo histórico se debe
  documentar el fondo de apertura contrastado con los comprobantes y enviarlo
  en `verifiedOpeningCashMinor` como entero, incluso cuando sea cero. Sin ese
  dato la API devuelve 409 `SHIFT_HISTORICAL_CLOSE`. La foto anterior conserva
  los importes originales y registra por separado el fondo verificado, la
  fecha y quién reabrió. Un cierre con conteo no permite cambiar su fondo.

Los cierres históricos devuelven `null` para el conteo y la diferencia.
Para consultar un plan por cualquier identificador, incluido `capabilities`,
usar `GET /admin/plans/by-id/:planId`. La ruta `GET /admin/plans/capabilities`
sigue devolviendo el catálogo.
