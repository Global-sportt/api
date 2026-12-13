# ADR-007 — Eventos deportivos: modelo, permisos y estados

- **Estado:** aceptado
- **Fecha:** 2026-12-02
- **Contexto:** bloque «Eventos deportivos» del API de Reservas. La sede necesita
  crear competencias (fútbol, pádel, tenis), inscribir equipos o jugadores,
  cobrar la inscripción, programar partidos y publicar la tabla de posiciones.

## Decisión

### Modelo

- `Sport` es un catálogo global (`futbol`, `padel`, `tenis`) sembrado por
  `prisma/seed.ts`. El `code` es el identificador estable para elegir la tabla.
- `Competition` pertenece a una sede (`establishmentId`) y a un deporte. Define
  modalidad (`teams` | `individual`), costo (`registrationFeeMinor`, en la
  unidad mínima cobrable de la moneda: COP en pesos enteros), criterios de
  desempate, duración de partido, fases, premio y reglas.
- `CompetitionGroup` es un grupo de una fase (`grupos`, `semifinal`, …). El
  deporte se hereda de la competencia; la fase permite separar la liguilla
  regular de una fase final. Se descartó duplicar `sportId` en el grupo para no
  abrir la puerta a un grupo con un deporte distinto al de su competencia.
- `Team` pertenece a una competencia, tiene líder y visibilidad
  (`public` | `private`). `TeamMember` guarda el líder y los integrantes.
- `TeamJoinRequest` materializa la solicitud de ingreso a un equipo privado; un
  equipo público agrega al jugador directamente. El líder resuelve la solicitud.
- `Registration` es la inscripción: de un equipo (`teamId`) o de un jugador
  individual (`userId`). Una competencia no admite dos inscripciones del mismo
  equipo ni del mismo jugador (índices únicos compuestos; los `NULL` de la
  columna que no aplica no colisionan en PostgreSQL).
- `Match` enfrenta dos inscripciones (`homeRegistrationId`,
  `awayRegistrationId`) y referencia el grupo cuando aplica.
- `MatchResult` tiene a lo sumo una fila por partido. Fútbol usa
  `homeScore`/`awayScore` (goles) y tarjetas; pádel/tenis usan sets y games. La
  tabla se calcula en vivo desde los resultados, sin tabla materializada.
- `RegistrationPayment` registra los intentos de pago con tarjeta de una
  inscripción (referencia idempotente, ids del proveedor, estado y monto).
- `EventNotification` es el aviso in-app del módulo: destinatario, competencia,
  equipo, tipo, título, cuerpo y `readAt`. Alcance mínimo actual: avisar al
  líder cuando un jugador solicita entrar a un equipo privado.

### Pago: por equipo, no por jugador

El costo de inscripción se cobra **una vez por equipo**. El líder crea el
equipo, su inscripción nace `pending_payment` si el costo es mayor que cero y
la paga por efectivo, transferencia o DaviPay. **Ningún jugador puede unirse a
un equipo público ni solicitar ingreso a uno privado mientras la inscripción
del equipo no esté pagada** (`TEAM_REGISTRATION_UNPAID`, 409); el equipo
tampoco puede programar partidos hasta estar `confirmed`.

En competencias individuales (pádel/tenis) cada jugador tiene su propia
inscripción y paga su propio costo.

### Estados de inscripción

| Estado | Significado | Transiciones |
| --- | --- | --- |
| `pending_payment` | Inscripción creada con costo > 0, sin pago registrado. | → `confirmed`, `rejected`, `cancelled` |
| `confirmed` | Pago registrado (o competencia gratuita); equivale a la inscripción «pagada/activa». | → `cancelled` |
| `rejected` | La sede rechazó la inscripción; se conserva para auditoría. | — |
| `cancelled` | Baja solicitada; se conserva para auditoría. | — |

La solicitud «pendiente de aprobación» de un equipo privado no es un estado de
`Registration`: vive en `TeamJoinRequest.status` (`pending` → `approved` |
`rejected`). Se consolidaron los seis estados propuestos en cuatro estados de
inscripción más el estado de la solicitud, para no duplicar la misma verdad en
dos tablas.

La regla se aplica en el servicio: un equipo/jugador solo puede entrar a un
partido si su inscripción está `confirmed`, y `confirmed` con costo > 0 exige
`paidAt`. Una competencia gratuita crea la inscripción ya `confirmed`.

### Permisos (`eventos:*`)

| Código | Alcances | Uso |
| --- | --- | --- |
| `eventos:read` | own, establishment, platform | Listar competencias, partidos, tabla, notificaciones y propias inscripciones. |
| `eventos:register` | own, establishment, platform | Crear equipo, unirse/solicitar ingreso, inscribirse individualmente. |
| `eventos:create` | establishment, platform | Crear y configurar competencias (dueño **y** administrador de sede). |
| `eventos:manage` | establishment, platform | Grupos, asignaciones, partidos, resultados, estados y pagos manuales. |

Las ocho claves propuestas en el padre (`eventos.ver/crear/editar/reglas`,
`equipos.crear/gestionar`, `eventos.inscribir/resultados`) se consolidaron en
cuatro códigos `eventos:*` para no fragmentar la política: `read` cubre ver,
`create` cubre crear/editar/reglas, `register` cubre inscribir y gestionar el
propio equipo, y `manage` cubre resultados y operación. El mapeo queda así
documentado; ninguna ruta compara nombres de rol.

`own` se resuelve contra el `userId` del actor que inyecta el guard; el servicio
sigue comprobando propiedad y visibilidad del equipo. La política
`cerbos/policies/eventos.yaml` replica la condición de alcance de `booking`.

El middleware de eventos (`EventsAccessMiddleware`) sólo valida que el actor
tenga algún permiso del grupo `eventos:*`. Además, **cada** acción y consulta de
administración de torneos (competencias, grupos y asignaciones, estado de
inscripción, pago manual, partidos, resultados, tabla y calendario) llama a
`EventVenueAccessService.assertManages` antes de ejecutar: resuelve el permiso
de grupo `eventos:manage` (alcance `establishment` o `platform`, membresía
activa) **y** la capacidad `eventos.gestionar` del plan de esa sede. Un actor
sin gestión recibe 403 `VENUE_FORBIDDEN` y una sede sin la capacidad 403
`CAPABILITY_DENIED`, ambos antes de leer o escribir nada. La capacidad se
resuelve con `PlanEventCapabilityAdapter` y `CapabilityResolver` (bloque
Planes, `establishments.plan_id`) **por sede**; no hay implementación
permisiva ni bypass para el Maestro, y ninguna decisión compara nombres de
plan: sólo el código de capacidad del catálogo.

### Notificaciones in-app

`EventNotification` + `EventNotificationsService` + rutas
`GET /me/eventos/notificaciones` y `PATCH /me/eventos/notificaciones/:id/leida`.
La creación ocurre en la misma transacción que la solicitud de ingreso, así que
no se pierde el aviso si falla la escritura. Una solicitud ya pendiente es
idempotente y no vuelve a notificar. No hay correo, push ni cola externa.

### Pago de inscripción

- Efectivo/transferencia: `eventos:manage` registra `paymentMethod`, `paidAt` y
  pasa la inscripción a `confirmed`.
- Tarjeta: `POST .../pago-davipay` crea un `RegistrationPayment` `pending` y una
  sesión de checkout reutilizando `DavipayClient`/`MockDavipayGateway` del
  módulo de card-payments (clases exportadas, sin editar `card-payments/**`).
  La confirmación llega a `GET|POST /webhooks/davipay/eventos`, ruta pública
  propia que reutiliza la validación vigente del webhook de reservas: firma
  `sha256(customerId ^ pKey ^ x_ref_payco ^ x_transaction_id ^ x_amount ^
  x_currency_code)` (la firma cubre el comercio), referencia existente, moneda
  y monto conciliados, e idempotencia por `x_transaction_id`. El cobro y la
  inscripción se bloquean con `SELECT … FOR UPDATE` dentro de la misma
  transacción, así que un reintento concurrente no confirma dos veces.
  Los conceptos quedan aislados: una referencia de reserva (`cp_…`) responde
  404 en esta ruta y una de inscripción (`evt_…`) no existe en
  `booking_payments`, de modo que ningún webhook cierra el cobro del otro. El
  éxito nunca se acepta desde el cliente. Un monto que no concilia o una
  inscripción cancelada o ya pagada a mano no se confirman: el cobro conserva
  la transacción del proveedor y queda `paid_unmatched` (migración
  `20261214231000`) para revisión humana, con un único aviso
  `registration_payment_unmatched` que lleva el método y la fecha leídos bajo
  el `FOR UPDATE` de la inscripción.
  **Unidades COP:** esta rama ya incluye `0c08fc0` («cobrar con la unidad mínima
  de la moneda»). `toGatewayAmount`/`fromGatewayAmount` usan
  `currencyExponent('COP') === 0`, así que una inscripción de 50.000 COP viaja
  como `50000.00` y la confirmación vuelve a `50000n`; no hay `/100` ni en el
  cliente ni en el webhook. No reintroducirlo: el cargo saldría 100 veces por
  debajo.

### Tablas de posiciones

Orden mínimo, idéntico para fútbol y pádel/tenis:

1. puntos ↓ (3/1/0)
2. goles/tantos a favor ↓
3. goles/tantos en contra ↑ (menos es mejor)
4. total de tarjetas ↑ (amarillas + rojas, peso 1 por defecto)
5. nombre ↑ (determinismo)

En fútbol GF/GC son goles y las tarjetas salen de `MatchResult`. En pádel/tenis
los puntos se calculan igual (3/1/0 por partido) y GF/GC son los **sets**
ganados/perdidos; games queda como detalle. No se usa la diferencia de goles
como criterio previo: el reglamento exige GF antes que GC.

La respuesta incluye `position`, el deporte, la modalidad y las filas; se puede
filtrar por `groupId` o `phase`.

### Rutas públicas y grupos

- `GET /eventos/competencias` y `GET /eventos/competencias/:id` incluyen
  `myRegistrationStatus` y `myTeamId` del usuario en sesión (inscripción
  individual o de su equipo), además de reglas y costo.
- `GET /eventos/competencias/:id/tabla` expone la misma tabla que la ruta de la
  sede sin exigir membresía.
- Grupos: `GET`, `POST`, `PATCH` y `DELETE`. La respuesta incluye participantes
  (equipos y jugadores individuales), conteo de partidos, partidos jugados y
  `phaseStatus` (`pending` | `in_progress` | `completed`). Un equipo o jugador
  no puede estar en dos grupos de la misma fase; un grupo con participantes o
  partidos no se borra.

## Consecuencias

- No se toca `src/modules/card-payments/**`: la confirmación de inscripciones usa
  su propia ruta `POST|GET /webhooks/davipay/eventos` y sólo reutiliza las clases
  exportadas (`DavipayClient`, `MockDavipayGateway`, `parseConfirmation`).
- Las capacidades de plan (`eventos.gestionar` y el límite de eventos) no se
  implementan aquí.
- Las vistas del portal (`/home/ubuntu/cliente`) no forman parte de esta rama.
- La competencia no borra historial: cancelar cambia estado, no elimina filas.
