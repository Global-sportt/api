# Inventario de endpoints — API local

**Fuente:** OpenAPI real en `http://127.0.0.1:3000/api/v1/docs-json` + controllers/DTOs del repo.
**Prefijo:** `/api/v1`. **Health:** fuera del prefijo (`/health/live`, `/health/ready`).
**Fecha:** 2026-12-06.

## Convenciones

- `Auth` = `Authorization: Bearer <access token>` salvo rutas públicas.
- `Tenant` = `TenantGuard` valida membresía activa en `:establishmentId`/`:id`.
- `Origin` obligatorio en métodos unsafe: `http://localhost:5173`.
- CSRF: si hay cookie `reservas_refresh`, enviar `X-CSRF-Token` igual a `reservas_csrf`. Exentos: login, register, forgot, reset, verify-email y refresh/logout con token en body.
- Errores: `application/problem+json` con `code`, `message`, `trace_id`, timestamp y path.

## Auth

| Método | Ruta | Auth | Cuerpo / query | Respuestas |
|---|---|---|---|---|
| GET | `/auth/residence-cities` | Pública | Sin parámetros | 200 lista DIVIPOLA de Colombia con `code`, `name`, `department` |
| POST | `/auth/register` | Pública | `email`, `password` (12–128), `firstName`, `lastName`, `nationalId` (6–10 dígitos), `residenceAddress`, `residenceCity`, `residenceCountry` (CO), `residenceCityCode` (DIVIPOLA de 5 dígitos), `birthDate` (YYYY-MM-DD), `sex` (`masculino`/`femenino`/`otro`/`no_especifica`) | 201 `{message, dev?}` (genérico si correo o cédula ya usados); 400; 422; 429 |
| POST | `/auth/verify-email` | Pública | `token` | 200 `{message}`; 400 |
| POST | `/auth/login` | Pública | `email`, `password`, `client?` (`web`/`mobile`) | 200 `AuthResponse`; 401; 403; 429 |
| POST | `/auth/refresh` | Cookie o body | `refreshToken?`, `client?` | 200 `AuthResponse`; 401 |
| POST | `/auth/logout` | Cookie o body | `refreshToken?` | 204 |
| POST | `/auth/logout-all` | Bearer | — | 200 `{message}` |
| GET | `/auth/me` | Bearer | — | 200 `UserResponse`; 401 |
| GET | `/auth/me/permissions` | Bearer | `establishmentId?` (UUID) | 200 `PermissionsSnapshot` + `ETag`/`X-Permissions-Version`; 304; 401; 422 |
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
| POST | `/admin/establishments` | Bearer; `establishment:create` platform | `name`, `slug`, `address`, `city`, `contactEmail`, `contactPhone`, `sport` (catálogo), `transferKey` (4–120), `ownerUserId`, `timezone?`, `currency?` | 201 + `defaultSpace` (`principal`); 400 `VALIDATION_ERROR`; 422 `OWNER_NOT_FOUND` |
| GET | `/admin/establishments` | Bearer; `establishment:read` platform | — | 200 |
| GET | `/me/establishments` | Bearer (sin Cerbos) | — | 200 |
| POST | `/me/establishments` | Bearer (sin Cerbos); onboarding portal | Igual que admin sin `ownerUserId` (owner = usuario autenticado) | 201 + `defaultSpace`; 400; 422 `OWNER_NOT_FOUND` |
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
| GET | `/me/bookings` | Bearer; `booking:read` own | `status?`, `spaceId?`, `playerId?`, `limit?`, `cursor?` (ignora `date`) | 200 `{ items, nextCursor, hasMore }` |
| GET | `/me/bookings/:id` | Bearer; `booking:read` own | — | 200; 404 |
| GET | `/me/bookings/:id/transfer-instructions` | Bearer; `booking:read` own | — | 200; 404 `BOOKING_NOT_FOUND`; 409 `PAYMENT_METHOD_NOT_TRANSFER`/`BOOKING_NOT_PENDING_PAYMENT`/`BOOKING_EXPIRED`/`TRANSFER_KEY_NOT_AVAILABLE` |
| POST | `/me/bookings/:id/cancel` | Bearer; `booking:cancel` own | — | 200; 404; 409 `INVALID_STATE`/`CANCELLATION_WINDOW_CLOSED`/`BOOKING_EXPIRED` |
| GET | `/establishments/:establishmentId/bookings` | Bearer + Tenant; `booking:read` establishment | `status?`, `spaceId?`, `playerId?`, `date?`, `limit?`, `cursor?` | 200 `{ items, nextCursor, hasMore }`; 403 T/P |
| POST | `/establishments/:establishmentId/bookings` | Bearer + Tenant; `booking:create` establishment | `spaceId`, `playerId`, `paymentMethod`, `startsAt`, `endsAt` + `Idempotency-Key?` | 201; 200 replay; 400; 404; 409; 422 `TRANSFER_KEY_REQUIRED` |
| POST | `/establishments/:establishmentId/bookings/:bookingId/approve` | Bearer + Tenant; `booking:confirm` | — | 200; 403 T/P; 404; 409 `INVALID_STATE`/`BOOKING_EXPIRED` |
| POST | `/establishments/:establishmentId/bookings/:bookingId/deny` | Bearer + Tenant; `booking:cancel` | — | 200; 403 T/P; 404; 409 `INVALID_STATE` |
| PATCH | `/establishments/:establishmentId/bookings/:bookingId/status` | Bearer + Tenant; `booking:manage` | `status` | 200; 403 T/P; 404; 409 |
| GET | `/establishments/:establishmentId/booking-notices` | Bearer + Tenant; `booking:read` establishment | `status?`, `unread?`, `limit?` (1–100, default 50) | 200; 403 T/P |
| POST | `/establishments/:establishmentId/booking-notices/:noticeId/read` | Bearer + Tenant; `booking:read` establishment | — | 200 `{ noticeId, readAt }`; 403 T/P; 404 `NOTICE_NOT_FOUND` |

Estados: `pending_payment`, `confirmed`, `checked_in`, `completed`, `cancelled`, `expired`, `no_show`.
Precio: calculado por el servidor desde la franja T5; el cliente no envía precio.
Idempotencia: misma clave + mismo hash (incluye `paymentMethod`) → 200 replay; misma clave + hash distinto → 409; reserva terminal → 409.
Transferencia: al crear con `paymentMethod=transfer` la reserva congela la llave vigente de la sede en `transfer_key_snapshot`; si la sede no tiene llave, ambos altas responden 422 `TRANSFER_KEY_REQUIRED`. El snapshot nunca se reescribe ni aparece en listados o en `GET /me/bookings/:id`. `GET /me/bookings/:id/transfer-instructions` devuelve la llave congelada solo al jugador dueño y solo si la reserva sigue pendiente de pago; la rotación posterior de la llave de la sede no altera reservas existentes.
Avisos internos: al guardar una reserva se crea un aviso por sede para el Administrador (`staff`) siempre y para el Dueño (`owner`) solo si `notifyOwnerOnBooking` está activo; el cliente que reservó nunca es destinatario. Crear y cancelar generan avisos distintos (`kind: created` / `cancelled`, único por reserva y motivo) con el mismo contenido de push: cancha, horario en la zona de la sede, cliente, pago original y enlace `/reservas/{id}`. El push se escribe en `notification_pushes` en la misma transacción; sin dispositivo queda `skipped_no_device` y el aviso sigue en la bandeja. El destinatario consulta con `?unread=true`, recibe `recipient.readAt` y marca leído con `POST .../{noticeId}/read` (idempotente, 404 si el aviso es ajeno). Sin destinatarios, la fila queda en `failed` con `failureReason: NO_RECIPIENTS`, `attempts` y `nextAttemptAt` para reintento. Los recordatorios al cliente se programan a -3 h, -1 h y al inicio (nunca a Administrador ni Dueño) y omiten horarios pasados y reservas canceladas o denegadas. El cierre diario emite `cierre.dia_cerrado` solo al Dueño, con snapshot del cierre y enlace, idempotente por cierre. `PATCH /establishments/:id` acepta el perfil y `notifyOwnerOnBooking` (booleano, default `false`); la llave se rota por `PUT /establishments/:id/transfer-key`.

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
| GET | `/establishments/:establishmentId/payments/recaudo` | Bearer + Tenant; `report:read` establishment | `from?`, `to?`, `status?`, `paymentMethod?`, `spaceId?`, `limit?`, `cursor?`, `includeSummary?` | 200; 400; 403 T/P; 404 |
| GET | `/establishments/:establishmentId/payments` | Bearer + Tenant; `report:read` establishment | *(mismos filtros que recaudo)* | 200 `{ items, nextCursor, hasMore }`; **deprecado** → usar recaudo |
| GET | `/establishments/:establishmentId/payments/summary` | Bearer + Tenant; `report:read` establishment | `from?`, `to?` | 200; **deprecado** → `recaudo?includeSummary=true` |

`from`/`to` son días locales del establecimiento e inclusivos, aplicados sobre `startsAt`; por defecto, `to` es el día local actual y `from` el día 1 de ese mes (máximo 366 días). **Recaudo** devuelve `movements` (misma fila que el ledger: `bookingId`, `publicCode`, `espacio`, `jugador`, horarios, `status`, `paymentMethod`, `totalMinor`, `currency`, `cancelledAt`), paginación (`nextCursor`, `hasMore`), `totalsByPaymentMethod` (cobrado en el rango por efectivo/transferencia/tarjeta), `cancelledInRange` y metadatos `from`/`to`/`timezone`/`currency`. Los filtros opcionales `status`, `paymentMethod` y `spaceId` solo acotan `movements` (y la paginación); `totalsByPaymentMethod`, `cancelledInRange` y el `summary` de `includeSummary=true` siguen calculándose sobre **todo** el rango local, sin esos filtros. Con `includeSummary=true` añade `summary` (`totalBookings`, `collected`, `cancelled`, `pendingPayment`, `expired`; montos string). `GET .../payments` solo expone `items`/`nextCursor`/`hasMore` como alias deprecado. `owner`/`staff` solo su sede; `platform-admin` cualquiera; jugador 403.

## Pagos con tarjeta (DaviPay) y liquidación

El cobro con tarjeta es el único que sale de la plataforma: el formulario de la tarjeta lo presenta DaviPay, de modo que la API nunca ve el número, el vencimiento ni el código de seguridad. La reserva con tarjeta nace en `pending_payment` con un `expires_at` holgado (`CARD_HOLD_TTL_MINUTES`, 20 min por defecto) y solo una confirmación verificada del gateway la pasa a `confirmed`.

Quién paga qué: el establecimiento recibe el valor completo de la reserva; la plataforma registra el 2,65 % del valor de la reserva; DaviPay descuenta su comisión del total cobrado. Por eso el total es un gross-up, no una suma:

```text
total = (reserva × (1 + 0,0265) + 690 × (1 + 0,19)) / (1 − 0,0264 × (1 + 0,19))
```

Con una reserva de 100.000 el total es 106.827: 2.650 de plataforma, ≈4.177 de pasarela y 100.000 para la sede. Todas las tasas (plataforma, pasarela, fija, IVA y recargo internacional del 0,8 %) son configuración (`PLATFORM_FEE_RATE`, `DAVIPAY_*`). El recargo internacional queda fuera de la fórmula porque el importe se fija al crear la sesión, antes de que el cliente elija la tarjeta; `DAVIPAY_REJECT_INTERNATIONAL=true` rechaza esas tarjetas mientras no se cobre.

| Método | Ruta | Auth / permiso | Cuerpo / query | Respuestas |
|---|---|---|---|---|
| POST | `/me/bookings/:id/card-payment` | Bearer; `booking:read` own | `cardOrigin?` (`national`/`international`) | 201; 409; 422; 503 |
| POST | `/establishments/:establishmentId/bookings/:bookingId/card-payment` | Bearer + Tenant; `booking:manage` | `cardOrigin?` | 201; 404; 409; 422; 503 |
| GET | `/establishments/:establishmentId/card-payments` | Bearer + Tenant; `payment:read` | `status?`, `settlement?` (`pending`/`paid`) | 200; 400; 403 T/P; 404 |
| GET | `/establishments/:establishmentId/settlements` | Bearer + Tenant; `payment:read` | — | 200; 403 T/P; 404 |
| POST | `/establishments/:establishmentId/settlements` | Bearer + Tenant; `payment:settle` platform | `paymentIds?` | 201; 400; 403 P; 404; 409 |
| PATCH | `/establishments/:establishmentId/settlements/:settlementId` | Bearer + Tenant; `payment:settle` platform | `reference`, `paidAt?` | 200; 400; 403 P; 404 |
| GET/POST | `/webhooks/davipay` | Pública; firma `x_signature` | payload del gateway | 200; 400; 404; 503 |

Inicio: devuelve `paymentId`, `reference`, el desglose completo (`bookingAmountMinor`, `platformFeeMinor`, `gatewayFeeEstimatedMinor`, `totalMinor`, todos string), `internationalCardsAllowed` y `checkout {sessionId, checkoutScriptUrl, testMode}`. Repetir la llamada sobre la misma reserva devuelve la sesión viva, no crea otro cobro. Confirmación: es servidor a servidor, valida `sha256(customerId ^ pKey ^ x_ref_payco ^ x_transaction_id ^ x_amount ^ x_currency_code)` antes de tocar la base, es idempotente por `x_transaction_id` y responde 200 también al reintento. Un pago aprobado para una reserva ya vencida o cancelada **no la revive**: queda como `paid_unmatched` para devolución.

Libro: `entries` trae el desglose de cada intento (más `gatewayFeeReportedMinor` cuando se importe la comisión real del gateway) y `totals` separa `pendingMinor` (aprobado sin liquidar), `unmatchedMinor` (cobrado sin reserva viva), `settledMinor` (en un lote pendiente) y `paidOutMinor` (pagado a la sede). Las liquidaciones (`settlements`) agrupan pagos aprobados por la suma del valor de las reservas y guardan estado (`pending`/`paid`), fecha (`paidAt`) y referencia bancaria; así la transferencia fuera de banda queda en la base y no en un Excel paralelo. El pago con tarjeta está deshabilitado por defecto (`DAVIPAY_ENABLED=false`): las rutas de inicio responden 503.

## Captación

| Método | Ruta | Auth | Cuerpo | Respuestas |
|---|---|---|---|---|
| POST | `/public/join-leads` | Pública | `businessName`, `city`, `sports[]`, `contactName`, `contactEmail`, `contactPhone`, `consent` (true), `consentVersion`, `source` | 202 `{message}`; 400; 429; 503 |

Throttle propio de 5 envíos por minuto por IP. No usa base de datos: la solicitud se notifica por correo al buzón `LEADS_NOTIFY_TO` con el transporte de `AuthModule`. Sin destinatario o sin SMTP responde `503 LEAD_NOTIFICATIONS_NOT_CONFIGURED`; si el proveedor rechaza el envío, `503 LEAD_NOTIFICATION_FAILED`. Una `consentVersion` distinta de `LEADS_CONSENT_VERSION` es `400 CONSENT_VERSION_UNSUPPORTED`. Detalle, variables y ejemplos: `docs/captacion-sedes.md`.
## Eventos deportivos

| Método | Ruta | Auth | Cuerpo / query | Respuestas |
|---|---|---|---|---|
| GET | `/establishments/:establishmentId/eventos/deportes` | Bearer + Tenant; `eventos:read` | — | 200; 403 T/P; 404 |
| POST | `/establishments/:establishmentId/eventos/competencias` | Bearer + Tenant; `eventos:create` | `name`, `sportId`, `modality` + configuración | 201; 400; 403 T/P; 404; 409 |
| GET | `/establishments/:establishmentId/eventos/competencias` | Bearer + Tenant; `eventos:read` | `status?`, `sportCode?` | 200; 403 T/P; 404 |
| GET | `/establishments/:establishmentId/eventos/competencias/:competitionId` | Bearer + Tenant; `eventos:read` | — | 200 con conteos; 403 T/P; 404 |
| PATCH | `/establishments/:establishmentId/eventos/competencias/:competitionId` | Bearer + Tenant; `eventos:manage` | campos de configuración | 200; 400; 403 T/P; 404; 409 |
| GET | `/establishments/:establishmentId/eventos/competencias/:competitionId/grupos` | Bearer + Tenant; `eventos:read` | `phase?` | 200; 403 T/P; 404 |
| POST | `/establishments/:establishmentId/eventos/competencias/:competitionId/grupos` | Bearer + Tenant; `eventos:manage` | `name`, `phase?` | 201; 400; 403 T/P; 404; 409 |
| PATCH | `/establishments/:establishmentId/eventos/competencias/:competitionId/grupos/:groupId` | Bearer + Tenant; `eventos:manage` | `name?`, `phase?` | 200; 400; 403 T/P; 404; 409 |
| DELETE | `/establishments/:establishmentId/eventos/competencias/:competitionId/grupos/:groupId` | Bearer + Tenant; `eventos:manage` | — | 204; 403 T/P; 404; 409 `GROUP_NOT_EMPTY` |
| PATCH | `/establishments/:establishmentId/eventos/competencias/:competitionId/grupos/:groupId/asignaciones` | Bearer + Tenant; `eventos:manage` | `teamIds?` / `registrationIds?` | 200; 400; 403 T/P; 404 |
| GET | `/establishments/:establishmentId/eventos/competencias/:competitionId/inscripciones` | Bearer + Tenant; `eventos:read` | `status?`, `limit?` | 200; 403 T/P; 404 |
| PATCH | `/establishments/:establishmentId/eventos/competencias/:competitionId/inscripciones/:registrationId/estado` | Bearer + Tenant; `eventos:manage` | `status` | 200; 403 T/P; 404; 409 `PAYMENT_REQUIRED`/`REGISTRATION_CLOSED` |
| POST | `/establishments/:establishmentId/eventos/competencias/:competitionId/inscripciones/:registrationId/pago` | Bearer + Tenant; `eventos:manage` | `method` (`cash`/`transfer`) | 201; 400; 403 T/P; 404; 409 |
| GET | `/establishments/:establishmentId/eventos/competencias/:competitionId/partidos` | Bearer + Tenant; `eventos:read` | `groupId?`, `status?` | 200; 403 T/P; 404 |
| POST | `/establishments/:establishmentId/eventos/competencias/:competitionId/partidos` | Bearer + Tenant; `eventos:manage` | `homeRegistrationId`, `awayRegistrationId`, `groupId?`, `scheduledAt?` | 201; 400; 403 T/P; 404; 409 |
| POST | `/establishments/:establishmentId/eventos/competencias/:competitionId/partidos/:matchId/resultado` | Bearer + Tenant; `eventos:manage` | `homeScore`, `awayScore`, `homeGames?`, `awayGames?`, tarjetas | 201; 400; 403 T/P; 404; 409 |
| GET | `/establishments/:establishmentId/eventos/competencias/:competitionId/tabla` | Bearer + Tenant; `eventos:read` | `groupId?` o `phase?` | 200; 400; 403 T/P; 404 |
| GET | `/eventos/competencias` | Bearer; `eventos:read` own | `establishmentId`, `sportCode?` | 200; 400; 403 |
| GET | `/eventos/competencias/:competitionId` | Bearer; `eventos:read` own | — | 200 con `myRegistrationStatus`; 403; 404 |
| GET | `/eventos/competencias/:competitionId/tabla` | Bearer; `eventos:read` own | `groupId?` o `phase?` | 200; 400; 403; 404 |
| GET | `/eventos/competencias/:competitionId/equipos` | Bearer; `eventos:read` own | — | 200; 403; 404 |
| POST | `/eventos/competencias/:competitionId/equipos` | Bearer; `eventos:register` own | `name`, `visibility?` | 201; 400; 403; 404; 409 |
| POST | `/eventos/competencias/:competitionId/inscripciones` | Bearer; `eventos:register` own | — (jugador del token) | 201; 403; 404; 409 |
| POST | `/eventos/equipos/:teamId/ingreso` | Bearer; `eventos:register` own | — | 201 `joined`/`requested`; 403; 404; 409 |
| GET | `/eventos/equipos/:teamId/solicitudes` | Bearer; `eventos:register` own | `status?` | 200; 403; 404 |
| PATCH | `/eventos/equipos/:teamId/solicitudes/:requestId` | Bearer; `eventos:register` own | `status` (`approved`/`rejected`) | 200; 400; 403; 404; 409 |
| POST | `/eventos/inscripciones/:registrationId/pago-davipay` | Bearer; `eventos:register` own | — | 201 con `checkout`; 403; 404; 409; 503 |
| GET/POST | `/webhooks/davipay/eventos` | Pública; firma `x_signature` | payload del gateway | 200; 400; 404; 409; 503 |
| GET | `/me/eventos/inscripciones` | Bearer; `eventos:read` own | `status?`, `limit?` | 200; 403 |
| GET | `/me/eventos/notificaciones` | Bearer; `eventos:read` own | `unreadOnly?`, `limit?` | 200; 400; 403 |
| PATCH | `/me/eventos/notificaciones/:notificationId/leida` | Bearer; `eventos:read` own | — | 200; 403; 404 |

Estados de inscripción: `pending_payment` → `confirmed` (exige pago si hay costo), `rejected` o `cancelled`. Una competencia gratuita nace `confirmed`. El pago es **por equipo**: el líder paga y solo entonces el equipo puede sumar integrantes. La tabla se calcula en vivo con el orden puntos → GF → menor GC → total de tarjetas, también en pádel/tenis.

Toda ruta de administración de torneos —acciones **y consultas**: grupos, inscripciones, pago manual, partidos, resultados, tabla y calendario— repite en el servicio la comprobación de gestión de la sede antes de ejecutar: permiso de grupo `eventos:manage` (o plataforma) y capacidad `eventos.gestionar` del plan de la sede. Un actor sin gestión recibe 403 `VENUE_FORBIDDEN`; una sede sin la capacidad, 403 `CAPABILITY_DENIED`, y no se escribe nada. La comprobación es por sede: una competencia multisede exige el permiso y el plan de cada sede implicada.

El inicio de DaviPay para inscripciones reutiliza el gateway de card-payments y la confirmación llega a `/webhooks/davipay/eventos`: valida la misma firma, referencia, comercio, moneda y monto, es idempotente por `x_transaction_id` y serializa reintentos concurrentes con `SELECT … FOR UPDATE` sobre el cobro y la inscripción. Cada concepto cierra solo sus cobros: una referencia `cp_` en el webhook de inscripciones (o una `evt_` en el de reservas) responde 404. Un monto que no concilia o una inscripción cancelada **no** se confirman: el cobro queda `pending` con la transacción del proveedor registrada, para soporte y devolución.

## Subscriptions

| Método | Ruta | Auth / permiso | Cuerpo | Respuestas |
|---|---|---|---|---|
| GET | `/public/plans` | Pública | — | 200 catálogo del portal (`checkout.supported: false`) |
| GET | `/subscriptions/plans` | Bearer | — | 200 catálogo (precio por periodicidad y límites); 401 |
| GET | `/establishments/:establishmentId/subscription` | Bearer + Tenant; `establishment:read` | — | 200 estado/plan vigente; 403; 404 |
| POST | `/establishments/:establishmentId/subscription` | Bearer + Tenant; `establishment:update` | `planId` (`basic`/`premium`), `periodicity` (`monthly`/`quarterly`/`yearly`) | 201 con `checkout`; 400; 403; 409; 503 |
| POST | `/establishments/:establishmentId/subscription/payment-session` | Bearer + Tenant; `establishment:update` | — | 201 con `checkout`; 403; 404; 409; 503 |
| POST | `/establishments/:establishmentId/subscription/upgrade-quote` | Bearer + Tenant; `establishment:update` | `planId` (`basic`/`premium`) | 201 cotización; 403; 404; 409 |
| POST | `/establishments/:establishmentId/subscription/upgrade` | Bearer + Tenant; `establishment:update` | `quoteId`, `confirmed: true` | 201 con `checkout`; 400; 403; 404; 409 |
| POST | `/establishments/:establishmentId/subscription/downgrade` | Bearer + Tenant; `establishment:update` | `planId` (`free`/`basic`/`premium`) | 201 estado; 403; 404; 409 |
| GET | `/establishments/:establishmentId/subscription/consents` | Bearer + Tenant; `establishment:read` | — | 200; 403; 404 |
| POST | `/establishments/:establishmentId/subscription/consents` | Bearer + Tenant; `establishment:update` | `type` (`stored_reference`/`masked_card_data`) | 201; 400; 403; 404 |
| DELETE | `/establishments/:establishmentId/subscription/consents/:type` | Bearer + Tenant; `establishment:update` | — | 200; 403; 404 |
| POST/DELETE | `/establishments/:establishmentId/subscription/auto-charge-consent` | Bearer + Tenant; `establishment:update` | — | 201/200; 403; 404 |
| POST | `/establishments/:establishmentId/subscription/payment-method` | Bearer + Tenant; `establishment:update` | `tokenReference?`, `maskedCard?` | 403 sin consentimiento; 501 sin tokenización del proveedor |
| GET/POST | `/webhooks/davipay/subscriptions` | Pública; firma `x_signature` | payload del gateway | 200; 400; 404; 409 |

El plan solo se aplica con un pago confirmado: el alta y el ascenso devuelven
la sesión de checkout y mantienen los límites Free hasta el webhook. `pending`
no pausa; un rechazo definitivo pausa y aplica Free; un pago confirmado
restaura. El proceso diario (`npm run subscriptions:daily`) es idempotente y
crea como máximo un cobro automático por período.

## Health

| Método | Ruta | Auth | Respuesta |
|---|---|---|---|
| GET | `/health/live` | Pública | 200 `{status, uptime, timestamp}` |
| GET | `/health/ready` | Pública | 200; 503 `DATABASE_UNAVAILABLE` |

## Variables de colección

`baseUrl`, `healthUrl`, `origin`, tokens por rol, `csrfToken`, IDs de establecimiento/espacio/membresía/reserva, `idempotencyKey`, `bookingDate`, `bookingStart`, `bookingEnd`.
