# Contrato de pago de reservas para el móvil

Complementa [móvil PR 9](https://github.com/Global-sportt/movil/pull/9).

## ClickUp

- [Instrucciones para transferencias confirmadas](https://app.clickup.com/t/17tj301mvaq), [consulta del titular](https://app.clickup.com/t/17tj301mvar), [alta y consulta HTTP](https://app.clickup.com/t/17tj301mvat), [permisos y estados](https://app.clickup.com/t/17tj301mvau): implementados; la reserva mantiene su estado confirmado y la llave congelada solo se entrega por el endpoint de instrucciones. Se conserva el acceso a pendientes vigentes, sin exponer llaves en listados o detalles.
- [Validación en CI](https://app.clickup.com/t/17tj301mvav): requiere el resultado del PR antes de integrar.
- [Bloqueo de ocho minutos](https://app.clickup.com/t/17tj301mvb1): nuevas reservas limitadas a ocho minutos; migración de pendientes preexistentes y liberación transaccional de solapamientos vencidos. Los reintentos conservan expiresAt. El checkout se serializa por reserva, revalida el estado después de bloquear y no devuelve enlaces si vencen durante la consulta o llamada al proveedor. Si otra petición retiene la fila más de 2 segundos, responde 409 `BOOKING_BUSY` en lugar de un error interno.
- [Confirmación atómica](https://app.clickup.com/t/17tj301mvb4): se conserva la conciliación existente; pagos tardíos quedan como paid_unmatched sin revivir reservas.

## Despliegue y datos

Aplicar `prisma migrate deploy`. La migración `20270101042000_card_hold_eight_minutes` reduce los holds de tarjeta pendientes existentes a un máximo de ocho minutos desde createdAt; no cambia reservas confirmadas. Configurar `CARD_HOLD_TTL_MINUTES=8`; valores antiguos mayores se limitan a ocho para no impedir el arranque.

`GET /me/bookings` y `GET /me/bookings/:id` añaden `establishment: {name, slug, timezone}`, `space: {name, slug}` y `paymentStatus`. El estado de pago procede del último intento de tarjeta o de los abonos de crédito. Cuando no hay evidencia para efectivo/transferencia, es null: confirmed no implica paid.

Los vencidos se conservan como filas expired para mantener idempotencia y las referencias de pagos. Se liberan de la restricción de ocupación dentro de la transacción que crea la reserva sustituta, aunque el proceso periódico no haya corrido. Cada hold retirado por esa transacción deja su evento `booking.expired` en la auditoría tras el commit. No se realiza borrado físico en cascada de registros financieros.

## Validación reproducible

- Unitarias de reservas, configuración, serialización y pagos; typecheck y ESLint.
- HTTP con PostgreSQL 16 y Cerbos 0.58.0 reales: alta por transferencia seguida de consulta sin alterar estado, titularidad, estados terminales, llave ausente, concurrencia, reelección tras vencer y checkout simultáneo para la misma reserva.
- En Docker/Windows puede ser necesario `E2E_CERBOS_TIMEOUT_MS=5000` junto con `E2E_REAL_CERBOS=1` para la suite de reservas. Solo modifica el cliente de pruebas; las políticas y el timeout de producción de 200 ms permanecen iguales.

## Pendientes externos

La interfaz actual de la pasarela no expone caducidad o invalidación del checkout alojado. No se puede certificar que un enlace ya abierto deje de aceptar dinero al vencer sin documentación del proveedor y validación sandbox. El rechazo local y la conciliación tardía no sustituyen ese criterio. Las pruebas en Android/iOS y el recorrido del portal desplegado también requieren evidencia separada. El débito automático sigue desactivado.

## Evidencia local

- Suite unitaria completa: 208 suites, 2359 pruebas aprobadas y 2 omitidas.
- Integración: 56 pruebas aprobadas en reservas (34), reservas extendidas y tarjeta (22); PostgreSQL y Cerbos reales. En la suite de reservas se usó el timeout local de 5000 ms indicado arriba.
- Políticas Cerbos: 283 casos aprobados. Typecheck sin errores y ESLint sin errores.
