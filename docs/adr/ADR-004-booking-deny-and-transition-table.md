# ADR-004 — `booking:deny` y tabla única de transiciones

- Estado: aceptado
- Fecha: 2026-11-29

## Contexto

`booking:cancel` autorizaba dos operaciones distintas:

- el jugador cancela su propia reserva (`POST /me/bookings/:id/cancel`, scope
  `own`);
- el staff/owner deniega una reserva desde el aviso interno
  (`POST .../bookings/:id/deny`, scope `establishment`).

Además, la misma transición era alcanzable por dos rutas con permisos
distintos: `POST .../approve` (`booking:confirm`) y `PATCH .../status`
(`booking:manage`); `POST .../deny` (`booking:cancel`) y `PATCH .../status`
(`booking:manage`).

## Decisión

1. `booking:deny` (establishment/platform, `isSensitive: true`) es el permiso
   de la ruta de denegación del tenant. `booking:cancel` queda para el jugador
   (y para staff/owner en su alcance de establishment, que ya lo tenían).
2. `booking:deny` se concede a owner y staff, no a player.
3. Se crea `BOOKING_ROUTE_PERMISSIONS` como única tabla
   transición → permiso → ruta. El test de contrato la compara con el
   inventario real del `RoutePolicyRegistry`.
4. **Regla explícita para la doble ruta**: cada ruta exige su permiso y ninguno
   sustituye al otro. Un principal con solo `booking:confirm` no puede usar
   `PATCH .../status`; uno con solo `booking:manage` no puede usar
   `POST .../approve`. Se conserva el comportamiento actual de `PATCH`
   (puede alcanzar los mismos estados con `booking:manage`) para no romper el
   contrato existente; lo que se prohíbe es que un permiso abra la ruta ajena.

## Consecuencias

- El jugador con `booking:cancel` recibe 403 en la ruta de deny; antes también,
  pero por no tener scope establishment. Ahora la razón es explícita y no
  depende de que ningún grupo de jugador reciba `establishment`.
- `booking:deny` es sensible: la decisión se audita con `sensitive: true` y el
  servicio emite `booking.denied`.
- Un principal con `booking:confirm` no puede denegar, y uno con
  `booking:deny` no puede aprobar. Tests Cerbos: `confirm_only` y
  `manage_only`.
- La tabla evita que una ruta nueva se añada con un permiso improvisado: el
  test de contrato falla si el inventario y la tabla no coinciden.

## Alternativas descartadas

- **Unificar approve/deny con `booking:manage`**: elimina la granularidad que
  motiva `booking:confirm`/`booking:deny`; el aviso operativo dejaría de poder
  aprobar sin conceder el control total de estados.
- **Prohibir en `PATCH` las transiciones a confirmed/cancelled**: sería la
  separación más estricta, pero rompe el contrato actual de `PATCH .../status`
  y no es necesario para el criterio: lo que se exige es que un permiso no
  habilite la ruta ajena.
