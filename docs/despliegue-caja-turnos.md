# Activación de la caja de turnos

La API y el portal deben actualizarse en una misma ventana. El cliente anterior
omite el conteo y la API anterior rechaza el campo nuevo. El valor cero significa
que se contó la caja y estaba vacía. Nunca completar un conteo omitido con cero.

1. Antes de migrar, comprobar el estado de Prisma y el volumen de
   `shifts` y `shift_closes`. Estas migraciones sustituyen las versiones
   preliminares del PR. Si se aplicaron esas versiones en un entorno de prueba,
   revisar su historial antes de actualizarlo. Los ceros de esa versión por sí
   solos no permiten identificar qué cierres tenían un conteo real.
2. Coordinar con las sedes una pausa en los cierres de turno y de día. Evitar
   el cambio cerca del cierre diario. Esperar a que terminen los cierres en curso.
3. Aplicar las migraciones antes de reconciliar permisos y actualizar la API.
   La base exige que cada nuevo cierre incluya `shift_total_minor`. Una imagen
   antigua que intente guardar la foto sin ese dato revierte la transacción
   completa, incluso si el personal ya recibió el permiso de cierre.
4. Publicar el cliente con el campo obligatorio `countedCashMinor` y recargar
   las sesiones abiertas. En una sede de prueba verificar que un cierre sin
   conteo falla sin cerrar el turno y que el personal puede cerrar con un
   conteo explícito. Verificar la diferencia y los retiros antes de reanudar.
5. Ante una reversión automática de la API, mantener la pausa y restaurar
   versiones compatibles de ambos componentes. La reversión de la imagen no
   revierte migraciones ni permisos. No restaurar los valores por defecto para
   forzar un cierre. Repetir las verificaciones del paso anterior.

Los cierres históricos devuelven `null` para el conteo y la diferencia.
Para consultar un plan por cualquier identificador, incluido `capabilities`,
usar `GET /admin/plans/by-id/:planId`. La ruta `GET /admin/plans/capabilities`
sigue devolviendo el catálogo.
