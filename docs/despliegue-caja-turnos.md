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
3. Aplicar las migraciones antes de reconciliar permisos y actualizar la API.
   La base exige que cada nuevo cierre incluya `shift_total_minor`. Una imagen
   antigua que intente guardar la foto sin ese dato revierte la transacción
   completa, incluso si el personal ya recibió el permiso de cierre.
4. Publicar el cliente compatible con el contrato de caja de abajo y recargar
   las sesiones abiertas. En una sede de prueba verificar que un cierre sin
   conteo falla sin cerrar el turno y que el personal puede cerrar con un
   conteo explícito. Verificar la diferencia y los retiros antes de reanudar.
5. Ante una reversión automática de la API, mantener la pausa y restaurar
   versiones compatibles de ambos componentes. La reversión de la imagen no
   revierte migraciones ni permisos. No restaurar los valores por defecto para
   forzar un cierre. Repetir las verificaciones del paso anterior.

## Contrato del portal

- Para cada retiro generar una clave aleatoria distinta antes del primer envío.
  Conservarla junto con la operación pendiente y enviarla en `Idempotency-Key`
  (hasta 200 caracteres). Reutilizar la clave y los datos si se pierde la
  respuesta, incluso tras recargar. En el mismo turno y con la misma cuenta,
  el servidor devuelve el retiro original, incluso después del cierre.
  Cambiar los datos devuelve 409 `IDEMPOTENCY_KEY_REUSED`. Una clave ausente
  devuelve 400. No generar otra clave para el mismo movimiento.
- Guardar `openingVersion` del turno al iniciar el arqueo. Enviar esa versión
  y `countedCashMinor` al cerrar. Ante 409 `SHIFT_OPENING_CHANGED`, descartar
  el conteo, recargar el turno y contar de nuevo. Nunca actualizar la versión
  automáticamente en una solicitud pendiente.

Los cierres históricos devuelven `null` para el conteo y la diferencia.
Para consultar un plan por cualquier identificador, incluido `capabilities`,
usar `GET /admin/plans/by-id/:planId`. La ruta `GET /admin/plans/capabilities`
sigue devolviendo el catálogo.
