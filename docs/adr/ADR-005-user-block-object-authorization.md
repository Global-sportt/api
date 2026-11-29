# ADR-005 — `user:block` con autorización de objeto

- Estado: aceptado
- Fecha: 2026-11-29

## Contexto

`user.yaml` permitía el alcance `establishment` comparando solo el
`establishmentId` del principal con el del recurso. La regla real —el objetivo
debe ser staff activo de esa sede y no ser owner en ninguna sede— vivía en
`assertOwnerCanBlock` y `assertTargetIsNotOwnerElsewhere` del servicio.

Consecuencia: el PDP por sí solo permitía a un owner bloquear a otro owner; el
servicio lo impedía después. La política no describía la regla que el negocio
aplica.

## Decisión

1. La ruta de tenant
   (`PATCH /establishments/:establishmentId/memberships/:membershipId/user-status`)
   pasa a `@AuthenticatedOnly()`: el guard valida identidad y `TenantGuard`
   valida membresía, pero la autorización de objeto se decide en el servicio.
2. `UserStatusService` carga el objetivo, calcula `targetIsStaff` y
   `targetIsOwner` (owner activo en cualquier sede) y llama al PDP con esos
   atributos. Si el PDP niega, responde 403. El servicio conserva sus
   aserciones como defensa en profundidad.
3. `user.yaml` exige, para el alcance `establishment`, `targetIsStaff == true`
   y `targetIsOwner == false`. Si faltan los atributos, la condición falla
   cerrada. El alcance `platform` sigue permitiendo cualquier objetivo.
4. La ruta de plataforma (`/admin/users/:userId/status`) no cambia: sigue con
   `@Authorize('user','block')` y el PDP permite por alcance platform.

## Consecuencias

- Cerbos pasa a ser el punto de decisión también para la regla de objetivo;
  el servicio la aplica igual si el PDP no está disponible (fail-closed).
- El registry marca la ruta de tenant como `authenticated-only`; el test de
  contrato lo refleja.
- La matriz añade los atributos del objetivo a las celdas de `user:block`.
- Tests Cerbos: owner→staff ALLOW, owner→owner DENY, platform→owner ALLOW,
  atributos ausentes DENY. Unit: el servicio rechaza cuando el PDP niega y
  pasa los atributos correctos.

## Alternativas descartadas

- **Guard que cargue el objetivo antes del PDP**: duplica la consulta y la
  lógica de “owner en cualquier sede” que el servicio ya necesita dentro de la
  transacción. El servicio es el punto natural porque ya bloquea la fila.
- **Dejar la regla solo en el servicio**: mantiene la política mintiendo sobre
  lo que autoriza y no cumple el criterio de que el PDP decida con los
  atributos del objetivo.
