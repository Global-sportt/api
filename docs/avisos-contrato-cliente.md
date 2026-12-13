# Contrato de avisos de reservas y cierre diario (API Reservas)

Versión: 2026-12-13 · Rama: `feature/cu-avisos` · Integración: `develop`.

Este documento es el contrato que consume el cliente (app móvil / panel web).
Define dos canales independientes:

1. **Aviso persistente** (bandeja interna de la sede): fila en base de datos,
   consultable y marcable como leído por su destinatario. No depende de que el
   usuario tenga un dispositivo registrado.
2. **Push**: copia del mismo contenido, encolada en un outbox persistente y
   enviada al conector móvil. Si el usuario no tiene dispositivo activo, la fila
   de push queda como `skipped_no_device` y el aviso persistente sigue en la
   bandeja.

## 1. Avisos de reserva (creada / cancelada)

Crear y cancelar son **hechos distintos**: una reserva puede tener un aviso
`created` y, más tarde, uno `cancelled`. La unicidad es `(booking_id, kind)`, por
lo que un reintento o una cancelación reenviada nunca duplica el aviso.

| Campo | Valor |
|---|---|
| `kind` | `created` \| `cancelled` |
| `establishmentId` | sede de la reserva |
| `bookingId` / `bookingPublicCode` | reserva y su código público |
| `space` | cancha (`id`, `name`) |
| `startsAt` / `endsAt` | instantes UTC |
| `client` | cliente de la reserva (`id`, `displayName`) |
| `totalMinor` / `currency` | pago original |
| `paymentMethod` | método de pago original |
| `url` | `/reservas/{bookingId}` (enlace a la reserva) |

Destinatarios (nunca el cliente de la reserva):

- **Administrador de sede** (`recipientRole: staff`): siempre.
- **Dueño** (`recipientRole: owner`): solo si la sede tiene
  `notifyOwnerOnBooking` habilitado por el Dueño/Maestro.
- Un miembro que acumula ambos grupos recibe un único aviso como `staff`.

Push (`data.url` = mismo enlace) con **el mismo contenido** para `created` y
`cancelled`:

```json
{
  "event": "reserva.creada" | "reserva.cancelada",
  "bookingId": "uuid",
  "publicCode": "ABC123",
  "space": { "id": "uuid", "name": "Cancha 1" },
  "schedule": {
    "startsAt": "2026-12-20T15:00:00.000Z",
    "endsAt": "2026-12-20T16:00:00.000Z",
    "startsAtLocal": "domingo, 20 de diciembre de 2026, 10:00",
    "endsAtLocal": "domingo, 20 de diciembre de 2026, 11:00",
    "timezone": "America/Bogota"
  },
  "client": { "id": "uuid", "displayName": "Ana" },
  "payment": {
    "method": "cash",
    "totalMinor": "25000",
    "currency": "COP",
    "amount": "$ 25.000,00"
  },
  "url": "/reservas/{bookingId}"
}
```

## 2. Consulta y marcado leído (destinatario)

```http
GET /establishments/{establishmentId}/booking-notices?unread=true&limit=50
Authorization: Bearer <token>
```

Devuelve solo avisos dirigidos al autenticado en esa sede. Cada elemento:

```json
{
  "id": "uuid",
  "kind": "created",
  "status": "delivered",
  "bookingId": "uuid",
  "bookingPublicCode": "ABC123",
  "space": { "id": "uuid", "name": "Cancha 1" },
  "client": { "id": "uuid", "displayName": "Ana" },
  "startsAt": "2026-12-20T15:00:00.000Z",
  "endsAt": "2026-12-20T16:00:00.000Z",
  "totalMinor": "25000",
  "currency": "COP",
  "paymentMethod": "cash",
  "url": "/reservas/uuid",
  "recipient": { "role": "staff", "status": "delivered", "readAt": null },
  "createdAt": "2026-12-13T14:00:00.000Z"
}
```

```http
POST /establishments/{establishmentId}/booking-notices/{noticeId}/read
```

- Marca leído **solo** el aviso propio (`recipientUserId` = autenticado) y de la
  sede del path. Un aviso ajeno responde `404 NOTICE_NOT_FOUND`.
- Idempotente: repetir la marca devuelve el mismo `readAt` (`200`).
- Respuesta: `{ "noticeId": "uuid", "readAt": "2026-12-13T14:05:00.000Z" }`.

## 3. Recordatorios al cliente (jq7y)

Solo al **cliente** de la reserva, relativos al inicio en la zona horaria de la
sede: **-3 h**, **-1 h** y **al inicio**. Nunca a Administrador ni Dueño.

- Los recordatorios ya pasados al programar se omiten (no se crean).
- Se omiten reservas `cancelled`, `denied` (transición a `cancelled`) y las que
  no están `confirmed`/`checked_in`.
- `(booking_id, kind)` es único: el reconciliador puede correr N veces sin
  duplicar envíos.
- Un fallo de entrega es reintentable con backoff (`attempts`, `nextAttemptAt`)
  y sin duplicados: el envío se identifica por `dedupe_key` en el outbox.
- El push revalida el recordatorio antes de entregarlo, también en los
  reintentos: si la reserva se canceló, el destinatario cambió o el
  recordatorio venció (con la gracia del inicio), la fila del outbox queda
  `skipped_stale` sin entrega ni reintento.
- Los recordatorios no se envían si el inicio ya pasó (salvo la ventana de
  gracia del recordatorio de inicio).

## 4. Cierre diario (kqk8 / a-d)

Evento `cierre.dia_cerrado`, emitido al cerrar el día local:

- **Destinatario: solo el Dueño** (rol `owner`), nunca Administrador ni cliente,
  con enlace al cierre.
- `payload` = snapshot inmutable del cierre (conteos, total y totales por
  espacio) y `url` = `/establecimientos/{establishmentId}/cierres/{date}`.
- **Idempotente por cierre**: `dedupe_key = day_close:{dayCloseId}` y unicidad
  `(dedupe_key, recipient_user_id)`; recalcular un día reabierto no vuelve a
  emitir el evento.

```json
{
  "event": "cierre.dia_cerrado",
  "dayCloseId": "uuid",
  "establishmentId": "uuid",
  "date": "2026-12-12",
  "bookingsCount": 12,
  "noShowCount": 1,
  "cancelledCount": 2,
  "totalMinor": "540000",
  "currency": "COP",
  "spaceTotals": [{ "spaceId": "uuid", "bookingsCount": 6, "noShowCount": 0, "totalMinor": "270000" }],
  "url": "/establecimientos/{establishmentId}/cierres/2026-12-12"
}
```

## 5. Estados del outbox de push

| Estado | Significado |
|---|---|
| `pending` | encolado, pendiente de entrega |
| `sent` | entregado al conector móvil |
| `skipped_no_device` | el destinatario no tiene dispositivo activo; el aviso persistente sigue disponible |
| `skipped_stale` | el hecho ya no aplica al entregar (reserva cancelada, destinatario cambiado o recordatorio vencido): no se entrega ni se reintenta |
| `failed` | agotó los reintentos |

Todos los avisos se escriben en la misma transacción que el hecho que los
origina: un fallo posterior del transporte no pierde el contenido.

## 6. Fuera de alcance

- No se contactan servicios reales de push ni de correo en esta entrega: el
  transporte por defecto solo registra el envío.
- Sin push a clientes por avisos internos de la sede.
