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

### Estados de inscripción

| Estado | Significado | Transiciones |
| --- | --- | --- |
| `pending_payment` | Inscripción creada con costo > 0, sin pago registrado. | → `confirmed`, `rejected`, `cancelled` |
| `confirmed` | Pago registrado (o competencia gratuita) y habilita programar partidos. | → `cancelled` |
| `rejected` | La sede rechazó la inscripción; se conserva para auditoría. | — |
| `cancelled` | Baja solicitada; se conserva para auditoría. | — |

La regla se aplica en el servicio: un equipo/jugador solo puede entrar a un
partido si su inscripción está `confirmed`, y `confirmed` con costo > 0 exige
`paidAt`. Una competencia gratuita crea la inscripción ya `confirmed`.

### Permisos (`eventos:*`)

| Código | Alcances | Uso |
| --- | --- | --- |
| `eventos:read` | own, establishment, platform | Listar competencias, partidos, tabla y propias inscripciones. |
| `eventos:register` | own, establishment, platform | Crear equipo, unirse/solicitar ingreso, inscribirse individualmente. |
| `eventos:create` | establishment, platform | Crear y configurar competencias. |
| `eventos:manage` | establishment, platform | Grupos, asignaciones, partidos, resultados, estados y pagos manuales. |

`own` se resuelve contra el `userId` del actor que inyecta el guard; el servicio
sigue comprobando propiedad y visibilidad del equipo. La política
`cerbos/policies/eventos.yaml` replica la condición de alcance de `booking`.

El middleware de eventos (`EventsAccessMiddleware`) sólo valida que el actor
tenga algún permiso del grupo `eventos:*`; la comprobación de **capacidad del
plan** queda como `TODO` explícito, porque las capacidades pertenecen al bloque
de Planes y no existen todavía.

### Pago de inscripción

- Efectivo/transferencia: `eventos:manage` registra `paymentMethod`, `paidAt` y
  pasa la inscripción a `confirmed`.
- Tarjeta: `POST .../pago-davipay` crea un `RegistrationPayment` `pending` y una
  sesión de checkout reutilizando `DavipayClient`/`MockDavipayGateway` del
  módulo de card-payments (clases exportadas, sin editar `card-payments/**`).
  **Pendiente documentado:** la confirmación por webhook sigue viviendo en el
  controlador de card-payments y solo busca `BookingPayment.reference`; para
  cerrar el ciclo de una inscripción hay que exponer un confirmador genérico
  (o un segundo webhook) desde ese módulo. Además, el arreglo de unidades COP
  del PR #59 aplica a `DavipayClient`; hasta que se integre, el monto de una
  inscripción COP se convierte con el `/100` actual y debe considerarse no
  apto para producción.

### Tablas de posiciones

- Fútbol: puntos (3/1/0), partidos jugados, GF, GC, diferencia, tarjetas
  amarillas y rojas. Orden: puntos ↓, diferencia ↓, GF ↓, amarillas ↑,
  rojas ↑, nombre ↑.
- Pádel/tenis: partidos jugados, ganados, perdidos, sets a favor/en contra,
  games a favor/en contra. Orden: ganados ↓, diferencia de sets ↓, diferencia
  de games ↓, nombre ↑.
- La respuesta incluye `position`, el deporte, la modalidad y las filas; se
  puede filtrar por `groupId` o `phase`.

## Consecuencias

- No se toca `src/modules/card-payments/**`; el pago con tarjeta de
  inscripciones queda iniciado pero no confirmado hasta el trabajo pendiente.
- Las capacidades de plan (`eventos.gestionar` y el límite de eventos) no se
  implementan aquí.
- Las vistas del portal (`/home/ubuntu/cliente`) no forman parte de esta rama.
- La competencia no borra historial: cancelar cambia estado, no elimina filas.
