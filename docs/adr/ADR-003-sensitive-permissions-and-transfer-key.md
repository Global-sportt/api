# ADR-003 — Permisos sensibles y rotación de la llave de transferencias

- Estado: aceptado
- Fecha: 2026-11-29

## Contexto

Dos problemas del mismo modelo:

1. `isSensitive` existía en el catálogo y en la tabla `permissions`, pero ningún
   guard, log ni respuesta lo leía. Prometía un control que no existía.
2. `PATCH /establishments/:id` permitía cambiar `transferKey` con
   `establishment:update`, un permiso marcado como **no** sensible y concedido
   a owner. Editar la dirección y rotar la llave que habilita pagos por
   transferencia compartían autorización.

## Decisión

### Permisos sensibles

`AuthorizationGuard` marca cada decisión con `sensitive: true|false` a partir
del catálogo y lo incluye en el evento estructurado `authorization.decision`.
No se implementa step-up ni motivo obligatorio: no hay un mecanismo de segundo
factor en la API y añadirlo sería inventar un requisito. El evento auditado es
el control real; un permission sensible deja de ser metadata muerta.

### Llave de transferencias

Se separa `establishment:transfer-key` (establishment/platform, `isSensitive:
true`) de `establishment:update` (perfil):

- `PUT /establishments/:id/transfer-key` exige el permiso nuevo.
- `PATCH /establishments/:id` deja de aceptar `transferKey`; el pipe estricto
  responde 400 si se envía.
- El permiso se concede a `owner` y a `platform-admin`, **no a `staff`**: la
  llave habilita el flujo de pago por transferencia y el staff no administra la
  sede.
- La rotación toma `SELECT ... FOR UPDATE` sobre la sede, igual que la creación
  de una reserva toma `FOR SHARE` para congelar la llave. El evento
  `establishment.transfer_key_rotated` registra actor, sede, alcance, si se
  limpió y si cambió; nunca el valor de la llave.

## Consecuencias

- Un principal con `establishment:update` y sin `establishment:transfer-key`
  puede editar el perfil y recibe 403 al intentar rotar la llave. Hay test de
  política Cerbos y e2e con un grupo `solo perfil`.
- Cambiar la llave queda auditado con actor y alcance, sin filtrar el secreto.
- El contrato HTTP cambia: el portal debe mover la rotación de `PATCH` a `PUT`.
  Es un cambio deliberado y previo a producción.
- `staff` deja de poder rotar la llave (antes tampoco podía, porque no tenía
  `establishment:update`); ahora la separación es explícita y no depende de que
  nadie conceda `update` a staff en el futuro.

## Alternativas descartadas

- **Mantener un solo permiso y marcarlo sensible**: no permite distinguir
  editar el perfil de rotar la llave; el criterio de aceptación exige que un
  principal con `update` no pueda rotar.
- **Eliminar `isSensitive`**: válido, pero perdía la señal de auditoría que el
  modelo ya declaraba y que el evento estructurado puede emitir sin coste.
