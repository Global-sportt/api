# Inventario de endpoints — API local

**Fuente:** OpenAPI real en `http://127.0.0.1:3000/api/v1/docs-json` + controllers/DTOs del repo.
**Prefijo:** `/api/v1`. **Health:** fuera del prefijo (`/health/live`, `/health/ready`).
**Fecha:** 2026-11-29.

## Convenciones

- `Auth` = `Authorization: Bearer <access token>` salvo rutas públicas.
- `Tenant` = `TenantGuard` valida membresía activa en `:establishmentId`/`:id`.
- `Origin` obligatorio en métodos unsafe: `http://localhost:5173`.
- CSRF: si hay cookie `reservas_refresh`, enviar `X-CSRF-Token` igual a `reservas_csrf`. Exentos: login, register, forgot, reset, verify-email y refresh/logout con token en body.
- Errores: `application/problem+json` con `code`, `message`, `trace_id`, timestamp y path.

## Auth

| Método | Ruta | Auth | Cuerpo / query | Respuestas |
|---|---|---|---|---|
| POST | `/auth/register` | Pública | `email`, `password` (12–128), `displayName?` | 201 `{message, dev?}`; 422; 429 |
| POST | `/auth/verify-email` | Pública | `token` | 200 `{message}`; 400 |
| POST | `/auth/login` | Pública | `email`, `password`, `client?` (`web`/`mobile`) | 200 `AuthResponse`; 401; 403; 429 |
| POST | `/auth/refresh` | Cookie o body | `refreshToken?`, `client?` | 200 `AuthResponse`; 401 |
| POST | `/auth/logout` | Cookie o body | `refreshToken?` | 204 |
| POST | `/auth/logout-all` | Bearer | — | 200 `{message}` |
| GET | `/auth/me` | Bearer | — | 200 `UserResponse`; 401 |
| POST | `/auth/password/change` | Bearer | `currentPassword`, `newPassword` (12–128) | 200; 409 |
| POST | `/auth/password/forgot` | Pública | `email` | 202 `{message, dev?}` |
| POST | `/auth/password/reset` | Pública | `token`, `password` (12–128) | 200 |
| GET | `/auth/csrf` | Pública | — | 200 `{csrfToken}` + cookie |
| GET | `/auth/providers` | Pública | — | 200 `{password, google}` |
| GET | `/auth/oauth/google/start` | Pública | `return_to?` | 302 a Google; 503 si no configurado |
| GET | `/auth/oauth/google/callback` | Pública | `code`, `state` (+ cookie binding) | 302 a la web |

**AuthResponse:** `accessToken`, `tokenType`, `expiresIn`, `accessTokenExpiresAt`, `user`; web añade `csrfToken`; mobile añade `refreshToken` y `refreshExpiresAt`.

## Establishments / memberships

| Método | Ruta | Auth / permiso | Cuerpo | Respuestas |
|---|---|---|---|---|
| POST | `/admin/establishments` | Bearer; `establishment:create` platform | `name`, `slug`, `timezone?`, `currency?`, `transferKey` (4–120), `ownerUserId` | 201; 400 `VALIDATION_ERROR`; 422 `OWNER_NOT_FOUND` |
| GET | `/admin/establishments` | Bearer; `establishment:read` platform | — | 200 |
| GET | `/me/establishments` | Bearer (sin Cerbos) | — | 200 |
| GET | `/establishments/:id` | Bearer + Tenant; `establishment:read` | — | 200; 403 T; 404 |
| PATCH | `/establishments/:id` | Bearer + Tenant; `establishment:update` | `name?`, `timezone?`, `currency?`, `address?`, `contactPhone?`, `contactEmail?`, políticas, `notifyOwnerOnBooking?` | 200; 400; 403 T/P; 404 |
| PUT | `/establishments/:id/transfer-key` | Bearer + Tenant; `establishment:transfer-key` (sensible) | `transferKey` (4–120; `null`/vacío la limpia) | 200; 400; 403 T/P; 404 |
| GET | `/establishments/:establishmentId/memberships` | Bearer + Tenant; `membership:read` | — | 200; 403 P/T |
| POST | `/establishments/:establishmentId/memberships` | Bearer + Tenant; `membership:manage` | `userId`, `groupSlug` (`staff`/`owner`) | 201; 403 P; 404; 409 |
| PATCH | `/establishments/:establishmentId/memberships/:membershipId` | Bearer + Tenant; `membership:manage` | `status?`, `groupSlug?` | 200; 403 P/T; 404; 409 |
| DELETE | `/establishments/:establishmentId/memberships/:membershipId` | Bearer + Tenant; `membership:manage` | — | 200; 403 P/T; 404; 409 |

Reglas: solo `platform-admin` asigna `owner`; owner asigna `staff`; el último owner no se puede quitar/degradar/suspender (`409 INVALID_STATE`). Asignar o promover un `owner` exige que la sede tenga `transferKey`; si no, responde `422 TRANSFER_KEY_REQUIRED`. El alta de sede exige `transferKey` (4–120) y `GET /public/establishments/:slug` nunca la expone. `PUT /establishments/:id/transfer-key` la rota o limpia (`null`/vacío) bajo `establishment:transfer-key`, separado de `establishment:update`; el cambio se audita con actor y alcance.

## Users / status

| Método | Ruta | Auth / permiso | Cuerpo | Respuestas |
|---|---|---|---|---|
| GET | `/admin/users` | Bearer; `user:read` platform | — | 200; 403 P |
| POST | `/admin/users/:userId/password` | Bearer; `user:reset-password` platform | `password` | 200; 403 P; 404; 422 |
| PATCH | `/admin/users/:userId/status` | Bearer; `user:block` platform | `status` (`active`/`suspended`) | 200; 400; 403 P; 404; 409 |
| PATCH | `/establishments/:establishmentId/memberships/:membershipId/user-status` | Bearer + Tenant; `user:block` con decisión de objeto en el servicio (objetivo staff, nunca owner) | `status` (`active`/`suspended`) | 200; 400; 403 P/T; 404; 409 |

Reglas: `active <-> suspended`; repetir el estado actual es un 200 sin escritura. Suspender revoca sesiones y refresh tokens del usuario y el login responde `403 ACCOUNT_SUSPENDED`. El dueño solo alcanza membresías `staff` activas de su sede: no puede tocar owners (ni de su sede ni de otra) ni membresías de otra sede. Un administrador no puede cambiar el estado de su propia cuenta (`409 CANNOT_CHANGE_OWN_STATUS`).

## Spaces / availability

| Método | Ruta | Auth / permiso | Query | Respuestas |
|---|---|---|---|---|
| GET | `/public/establishments/:slug/availability` | Pública | `date=YYYY-MM-DD`, `spaceId?` | 200; 400; 404 |
| GET | `/establishments/:id/spaces` | Bearer + Tenant; `space:read` | — | 200; 403 T/P; 404 |
| GET | `/establishments/:id/spaces/:spaceId/availability` | Bearer + Tenant; `space:read` | `date=YYYY-MM-DD` | 200; 400; 403 T/P; 404 |

La disponibilidad excluye reservas activas y holds `pending_payment` con `expires_at > now()`.

## Bookings

| Método | Ruta | Auth / permiso | Cuerpo / query | Respuestas |
|---|---|---|---|---|
| POST | `/bookings` | Bearer; `booking:create` own | `spaceId`, `paymentMethod`, `startsAt`, `endsAt` + `Idempotency-Key?` | 201; 200 replay; 400; 409 `SLOT_TAKEN`/`IDEMPOTENCY_KEY_REUSED`; 422 `TRANSFER_KEY_REQUIRED` |
| GET | `/me/bookings` | Bearer; `booking:read` own | `status?`, `spaceId?`, `playerId?` | 200 |
| GET | `/me/bookings/:id` | Bearer; `booking:read` own | — | 200; 404 |
| GET | `/me/bookings/:id/transfer-instructions` | Bearer; `booking:read` own | — | 200; 404 `BOOKING_NOT_FOUND`; 409 `PAYMENT_METHOD_NOT_TRANSFER`/`BOOKING_NOT_PENDING_PAYMENT`/`BOOKING_EXPIRED`/`TRANSFER_KEY_NOT_AVAILABLE` |
| POST | `/me/bookings/:id/cancel` | Bearer; `booking:cancel` own | — | 200; 404; 409 `INVALID_STATE`/`CANCELLATION_WINDOW_CLOSED`/`BOOKING_EXPIRED` |
| GET | `/establishments/:establishmentId/bookings` | Bearer + Tenant; `booking:read` establishment | `status?`, `spaceId?`, `playerId?` | 200; 403 T/P |
| POST | `/establishments/:establishmentId/bookings` | Bearer + Tenant; `booking:create` establishment | `spaceId`, `playerId`, `paymentMethod`, `startsAt`, `endsAt` + `Idempotency-Key?` | 201; 200 replay; 400; 404; 409; 422 `TRANSFER_KEY_REQUIRED` |
| POST | `/establishments/:establishmentId/bookings/:bookingId/approve` | Bearer + Tenant; `booking:confirm` | — | 200; 403 T/P; 404; 409 `INVALID_STATE`/`BOOKING_EXPIRED` |
| POST | `/establishments/:establishmentId/bookings/:bookingId/deny` | Bearer + Tenant; `booking:cancel` | — | 200; 403 T/P; 404; 409 `INVALID_STATE` |
| PATCH | `/establishments/:establishmentId/bookings/:bookingId/status` | Bearer + Tenant; `booking:manage` | `status` | 200; 403 T/P; 404; 409 |
| GET | `/establishments/:establishmentId/booking-notices` | Bearer + Tenant; `booking:read` establishment | `status?`, `limit?` (1–100, default 50) | 200; 403 T/P |

Estados: `pending_payment`, `confirmed`, `checked_in`, `completed`, `cancelled`, `expired`, `no_show`.
Precio: calculado por el servidor desde la franja T5; el cliente no envía precio.
Idempotencia: misma clave + mismo hash (incluye `paymentMethod`) → 200 replay; misma clave + hash distinto → 409; reserva terminal → 409.
Transferencia: al crear con `paymentMethod=transfer` la reserva congela la llave vigente de la sede en `transfer_key_snapshot`; si la sede no tiene llave, ambos altas responden 422 `TRANSFER_KEY_REQUIRED`. El snapshot nunca se reescribe ni aparece en listados o en `GET /me/bookings/:id`. `GET /me/bookings/:id/transfer-instructions` devuelve la llave congelada solo al jugador dueño y solo si la reserva sigue pendiente de pago; la rotación posterior de la llave de la sede no altera reservas existentes.
Avisos internos: al guardar una reserva se crea un aviso por sede para el Administrador (`staff`) siempre y para el Dueño (`owner`) solo si `notifyOwnerOnBooking` está activo; el cliente que reservó nunca es destinatario. Cada aviso devuelve `bookingId`, `bookingPublicCode`, cancha, horario, cliente, valor y `paymentMethod` para abrir la reserva. Sin destinatarios, la fila queda en `failed` con `failureReason: NO_RECIPIENTS`, `attempts` y `nextAttemptAt` para reintento. `PATCH /establishments/:id` acepta el perfil y `notifyOwnerOnBooking` (booleano, default `false`); la llave se rota por `PUT /establishments/:id/transfer-key`.

## Dashboard

| Método | Ruta | Auth / permiso | Query | Respuestas |
|---|---|---|---|---|
| GET | `/admin/dashboard` | Bearer; `report:read` platform | `from=YYYY-MM-DD?`, `to=YYYY-MM-DD?` | 200; 400; 403 P |

Periodo por defecto: últimos 30 días incluido hoy. Máximo 366 días y `from <= to`; las fronteras son días locales en `America/Bogota`. Respuesta: `period`, `establishments`, `users`, `bookings` (`period`, `today`, `byStatus`, `revenueMinor`, `currency`), `topEstablishments` (máx. 5) y `recentBookings` (máx. 10). `revenueMinor` suma `confirmed`, `checked_in`, `completed` y `no_show`; los BigInt se serializan como string. Un dueño/staff con scope `establishment` recibe 403: la ruta no lleva `establishmentId` y es solo de plataforma.

## Customers

| Método | Ruta | Auth / permiso | Query | Respuestas |
|---|---|---|---|---|
| GET | `/establishments/:establishmentId/customers` | Bearer + Tenant; `report:read` establishment | `limit?` (1–100; 50 por defecto) | 200; 400; 403 T; 404 |

Clientes fieles de la sede para el resumen del dueño. No hay tabla de clientes: la lista se calcula agrupando `bookings` por `player_id` y completando con `users`/`profiles`. Cada cliente devuelve `id`, `displayName` (`null` si no lo definió), `email`, `bookingsCount` (todas las reservas de esa sede, cualquier estado) y `lastBookingAt` (inicio de la reserva más reciente). Orden estable por id de jugador; el ranking por cantidad y la exclusión de canceladas llegan en entregas posteriores. `limit` acota la página y nunca supera 100; el aislamiento es siempre el `establishmentId` del path.

## Payments (ledger de pagos)

| Método | Ruta | Auth / permiso | Query | Respuestas |
|---|---|---|---|---|
| GET | `/establishments/:establishmentId/payments` | Bearer + Tenant; `report:read` establishment | `from=YYYY-MM-DD?`, `to=YYYY-MM-DD?`, `status?`, `paymentMethod?`, `spaceId?` | 200; 400; 403 T/P; 404 |
| GET | `/establishments/:establishmentId/payments/summary` | Bearer + Tenant; `report:read` establishment | `from=YYYY-MM-DD?`, `to=YYYY-MM-DD?` | 200; 400; 403 T/P; 404 |

`from`/`to` son días locales del establecimiento e inclusivos, aplicados sobre `startsAt`; por defecto, `to` es el día local actual y `from` el día 1 de ese mes (máximo 366 días). El listado incluye canceladas y cada fila trae `bookingId`, `publicCode`, `espacio {id,name}`, `jugador {id,displayName}`, `startsAt`, `endsAt`, `status`, `paymentMethod`, `totalMinor` (string), `currency` y `cancelledAt` (derivado de `updatedAt` en canceladas; `null` en el resto). El resumen trae `totalBookings`, `collected` por `cash`/`transfer`/`card` (`confirmed`, `checked_in`, `completed`, `no_show`) con `count`/`totalMinor` y su `total`, `cancelled` por método, `pendingPayment` y `expired`; todos los montos son string. `owner`/`staff` solo su sede; `platform-admin` cualquiera; jugador 403.

## Health

| Método | Ruta | Auth | Respuesta |
|---|---|---|---|
| GET | `/health/live` | Pública | 200 `{status, uptime, timestamp}` |
| GET | `/health/ready` | Pública | 200; 503 `DATABASE_UNAVAILABLE` |

## Variables de colección

`baseUrl`, `healthUrl`, `origin`, tokens por rol, `csrfToken`, IDs de establecimiento/espacio/membresía/reserva, `idempotencyKey`, `bookingDate`, `bookingStart`, `bookingEnd`.
