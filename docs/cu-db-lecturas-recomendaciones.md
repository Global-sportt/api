# Lecturas del panel CU-DB: mediciones y recomendaciones

Documento de apoyo para las tareas ClickUp `17tj301jq5e` / `f` / `g` / `h` /
`j` / `k`. Registra **mediciones** de las lecturas del panel con volumen
sintético, las **recomendaciones por consulta** y los **contratos propuestos**.

No incluye migraciones, procedimientos definitivos ni cambios de
comportamiento: la fuente ejecutable es `scripts/cu-bench-summary.ts` y este
texto explica qué se midió y qué conviene hacer después.

## Entorno reproducible

El entorno vive en `scripts/cu-test-env.sh` (PostgreSQL 16 en Docker):

- puerto publicado **solo en `127.0.0.1`** (`127.0.0.1:54329`), nunca `0.0.0.0`;
- contenedor con `--memory 768m`, `--memory-swap 768m`, `--cpus 1`,
  `--pids-limit 256` y `shared_buffers=128MB`, `work_mem=8MB`,
  `maintenance_work_mem=64MB`, `max_connections=25`;
- credenciales aleatorias por arranque en `.cu-test/postgres.env` (0600,
  ignorado por git) y jamás impresas por el script;
- una base `reservas_test` con **un esquema aislado por suite**
  (`cu_<suite>`), de modo que dos suites no comparten tablas ni datos;
- `run` toma `flock` (`/tmp/cu-api-test.lock` por defecto) y se ejecuta con un
  solo worker: `jest --config test/jest-e2e.json --runInBand`.

```bash
# 1) contenedor efímero
./scripts/cu-test-env.sh up

# 2) esquema aislado por suite (repetible; no toca otras suites)
./scripts/cu-test-env.sh suite smoke
./scripts/cu-test-env.sh suite bench

# 3) migrar + sembrar + verificar constraints dentro de la suite
./scripts/cu-test-env.sh run smoke -- npm run test:e2e

# 4) benchmark de lecturas (siembra 40 sedes / 120 canchas / 6.000 jugadores
#    / 201.600 reservas y mide 12 escenarios)
./scripts/cu-test-env.sh run bench -- npx ts-node scripts/cu-bench-summary.ts all

# 5) inspección y limpieza
./scripts/cu-test-env.sh psql bench
./scripts/cu-test-env.sh reset bench   # borra y recrea solo cu_bench
./scripts/cu-test-env.sh down          # contenedor + volumen + credenciales
```

Variables útiles: `CU_TEST_PORT`, `CU_TEST_MEMORY`, `CU_TEST_CPUS`,
`CU_TEST_LOCK` y, para el benchmark, `CU_BENCH_*` (ver cabecera del script).
El benchmark se niega a correr si el destino no es la base de test dedicada o
si el esquema no empieza por `cu_`.

## Metodología y volumen

- PostgreSQL 16-alpine, Node v26.12.1, 16 CPU / 61 GB en el host de pruebas.
- Datos sintéticos: **40 sedes, 120 canchas, 6.000 jugadores, 420 días × 4
  franjas = 201.600 reservas** (`cu_bench`).
- Cada escenario: 3 calentamientos + 15 repeticiones; se reporta p50/p95.
- "Viajes" = consultas efectivas a la base (incluye las que Prisma dispara en
  un `Promise.all` o en un bucle).
- Los planes (`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)`) se guardan en
  `.cu-test/bench-results.json` junto con los resultados crudos.

| escenario | viajes | p50 ms | p95 ms |
|---|---:|---:|---:|
| `resumen_mensual_prisma` | 9 | 337,38 | 397,67 |
| `resumen_mensual_funcion` | 1 | 308,27 | 348,47 |
| `clientes_fieles_prisma` | 2 | 5,62 | 7,70 |
| `clientes_fieles_ranking_sql` | 1 | 8,43 | 11,64 |
| `listado_reservas_tenant` | 1 | 4,69 | 5,45 |
| `detalle_reserva_contacto` | 2 | 2,27 | 5,26 |
| `cierre_dia_prisma` | 2 | 2,02 | 2,52 |
| `cierre_dia_agregado_sql` | 1 | 0,99 | 1,57 |
| `consolidado_maestro_bucle` | 80 | 102,15 | 113,57 |
| `consolidado_maestro_sql` | 1 | 21,56 | 75,83 |
| `listado_ciudad_prisma` | 1 | 77,79 | 90,32 |
| `listado_ciudad_sql` | 1 | 611,26 | 659,25 |

Tiempos de plan de las consultas agregadas propuestas: resumen por estado
**29,31 ms** (4.936 bloques); función experimental **303,05 ms** (11.000
bloques); ranking de clientes **4,16 ms**; listado de reservas **0,14 ms**;
cierre de día **0,09 ms**; consolidado maestro **24,63 ms**; listado ciudad
**729,60 ms**.

## Recomendaciones por consulta

### 1. Inventario de lecturas y resumen mensual (`17tj301jq5e`, `17tj301jq5f`)

**Hoy:** `DashboardService.getPlatformDashboard`
([dashboard.service.ts:172](/data/work/api-cu-qa/src/modules/dashboard/dashboard.service.ts:172))
lanza 8 consultas en `Promise.all` y una novena para resolver nombres de sedes
`buildTopEstablishments` ([dashboard.service.ts:273](/data/work/api-cu-qa/src/modules/dashboard/dashboard.service.ts:273)).
Medido: 9 viajes, p50 337 ms, p95 398 ms.

**Hallazgo:** el costo no está en los agregados. Una sola consulta agregada por
estado tarda **29 ms**; el resto del tiempo lo consume el listado global de
reservas recientes (`ORDER BY created_at DESC, id DESC LIMIT 10`), que con
201.600 filas hace un scan + sort completo al no existir índice por
`created_at`. La función experimental `cu_bench_month_summary` hace todo en 1
viaje pero repite ese scan global: 303 ms (11000 bloques), es decir **no mejora
el p50** (308 vs 337 ms) y esconde el problema.

**Recomendación:**

1. Consolidar los agregados del periodo en **una** consulta
   (`GROUP BY status`, `count` del día y `sum(total_minor)` con los estados de
   ingreso) y resolver el top de sedes en otra consulta con `JOIN
   establishments` + `ORDER BY bookings DESC LIMIT 5`. Pasar de 9 a ~4 viajes.
2. Dejar el listado de recientes como consulta aparte y **medir su costo
   aislado**; si sigue dominando, evaluar (en una tarea posterior con
   migración) un índice `(created_at DESC, id DESC)` o acotar la ventana de
   "recientes" al periodo. No se propone índice aquí.
3. **No adoptar** la función monolítica: 1 viaje pero mismo p50 y un plan más
   caro; además mezcla agregados con datos de contacto y recientes.

**Contrato propuesto** (lectura, sin SQL definitivo):

```ts
type PlatformDashboardRead = {
  period: { from: string; to: string; timezone: string };
  bookings: { period: number; today: number; byStatus: Record<BookingStatus, number>;
              revenueMinor: string; currency: string };
  topEstablishments: Array<{ id: string; name: string; bookings: number; revenueMinor: string }>;
  recentBookings: RecentBooking[]; // límite 10, orden created_at DESC, id DESC
};
```

### 2. Ranking de clientes fieles (`17tj301jq5g`)

**Hoy:** `CustomersService.list`
([customers.service.ts:41](/data/work/api-cu-qa/src/modules/customers/customers.service.ts:41))
hace un `groupBy playerId` y un `findMany` de usuarios/perfiles para resolver
nombre y celular. Medido: 2 viajes, p50 5,62 ms, p95 7,70 ms.

**Recomendación:** **mantener Prisma**. La variante de una sola consulta SQL
mide p50 8,43 ms (más lenta por el join y el orden por `count(*)`), así que
ahorrar un viaje no compensa. Si el contrato exige ranking por cantidad de
reservas, conservar los desempates actuales (`bookings_count DESC,
last_booking_at DESC, u.id ASC`) y el `LIMIT 50`; el orden actual por
`playerId` no es "fieles" y debería cambiarse en la capa API, no en SQL.

**Contrato propuesto:**

```ts
type FaithfulCustomer = {
  userId: string; displayName: string | null; email: string;
  phone: string | null;       // el enmascarado sigue en la API
  bookingsCount: number; lastBookingAt: string; // ISO UTC
};
// GET /establishments/:id/customers?sort=faithful&limit<=50&cursor
```

**Límites:** el filtro `establishmentId` sale del `TenantGuard`; la visibilidad
por plan/grupo (Cerbos) se aplica en la API y no se delega a SQL.

### 3. Listado y detalle de reservas (`17tj301jq5h`)

**Hoy:** listado con cursor keyset en `findBookingListPage`
([bookings.service.ts:623](/data/work/api-cu-qa/src/modules/bookings/bookings.service.ts:623)):
1 viaje, p50 4,69 ms, plan 0,14 ms. Detalle con contacto en
`getWithPlayerContact`
([bookings.service.ts:654](/data/work/api-cu-qa/src/modules/bookings/bookings.service.ts:654)):
función SQL + re-chequeo de visibilidad, 2 viajes, p50 2,27 ms.

**Recomendación:** **no cambiar el listado** (ya es 1 viaje con índice
`(establishment_id, starts_at)`). En el detalle, el segundo viaje es el que
aplica el `planFilter` de Cerbos; 2,27 ms no justifica mover autorización a
SQL. Si se quiere 1 viaje, la alternativa es pasar a la función los `space_id`
permitidos ya resueltos por la API, nunca el plan de Cerbos.

**Contrato propuesto:**

```ts
// ya vigente
type BookingPage = { items: BookingResponse[]; nextCursor: string | null; hasMore: boolean };
// opcional, 1 viaje: get_booking_with_player_contact(est, booking, allowed_space_ids uuid[])
```

**Límites:** correo y celular se enmascaran en la API
(`maskPhoneForReport`); la función solo devuelve filas del tenant y el
`planFilter` se sigue evaluando en la API.

### 4. Cierre de día (`17tj301jq5j`)

**Hoy:** `DayCloseService` lee la sede y luego todas las reservas del día para
resumir en memoria ([day-close.service.ts:224](/data/work/api-cu-qa/src/modules/bookings/day-close.service.ts:224)).
Medido: 2 viajes, p50 2,02 ms; el agregado SQL equivalente: 1 viaje, 0,99 ms
(plan 0,09 ms).

**Recomendación:** adoptar el **agregado por cancha** (`GROUP BY space_id` con
`FILTER` por estado) cuando el cierre se haga sobre días con muchas reservas.
Ganancia medida 2× y 1 viaje; el límite de tiempo es la zona horaria: los
instantes `[dayStart, dayEnd)` se calculan en la API con `zoned-time` y se
pasan como parámetros, nunca `date_trunc` con la zona del servidor.

**Contrato propuesto:**

```ts
type DayCloseSnapshot = {
  establishmentId: string; date: string; timezone: string; currency: string;
  spaces: Array<{ spaceId: string; bookings: number; noShow: number;
                  cancelled: number; revenueMinor: string }>;
  totals: { bookings: number; revenueMinor: string };
};
```

**Límites:** el cierre es escritura idempotente por `(establishment_id, date)`
y sigue en una transacción Prisma; esta propuesta solo cambia la lectura.

### 5. Consolidado maestro (`17tj301jq5k`)

**Hoy (patrón medido):** bucle de 2 consultas por sede = **80 viajes**, p50
102 ms. Una sola consulta agregada con `JOIN establishments` devuelve las 40
filas en **21,56 ms** (plan 24,63 ms), **~4,7× menos** y 1 viaje.

**Recomendación:** implementar el consolidado como **una** consulta agregada
por sede y periodo (`GROUP BY e.id, e.name, e.city`), con `ORDER BY bookings
DESC, e.name ASC` y paginación (`limit`/`offset` o cursor por nombre) para que
el costo no crezca con el número de sedes. Cuidado con el p95 (75,83 ms):
medir con más repeticiones antes de fijar un SLO.

**Contrato propuesto:**

```ts
type MasterConsolidation = {
  period: { from: string; to: string };
  rows: Array<{ establishmentId: string; name: string; city: string | null;
                bookings: number; completed: number; noShow: number;
                cancelled: number; revenueMinor: string }>;
  nextCursor: string | null;
};
```

**Límites:** solo `platform-admin` (permiso `establishment:read` a nivel
plataforma); si en el futuro el consolidado se expone a un grupo con alcance
restringido, la lista de sedes permitidas se resuelve en la API y se pasa como
`id = ANY($ids)`, no con reglas de Cerbos dentro del SQL. Reglas de negocio
(estados que cuentan como ingreso, moneda) siguen en la API.

### 6. Listado por ciudad (`17tj301jq5k`)

**Hoy:** no existe endpoint de listado por ciudad; se midieron dos formas de
implementarlo. Prisma con `_count` de relaciones: 1 viaje, **77,79 ms**. SQL
ingenuo con `LEFT JOIN spaces` + `LEFT JOIN bookings` y `count(DISTINCT ...)`:
1 viaje, **611,26 ms** (7,9× peor, plan 729,60 ms) por el fan-out de filas.

**Recomendación:** **no usar el join con fan-out**. Si se implementa, hacerlo
con Prisma `_count` (77,79 ms medidos) o con subconsultas escalares por sede
(`(SELECT count(*) FROM bookings b WHERE b.establishment_id = e.id)`) y medir
esa variante antes de fijarla; alternativa: vista/materialized view mantenida
por la tarea de consolidado, fuera de este alcance.

**Contrato propuesto:**

```ts
type CityListing = {
  cities: Array<{ city: string | null; establishments: number; spaces: number;
                  bookings: number }>;
};
```

**Límites:** visibilidad de sedes activas y permisos en la API; la ciudad es
texto libre (máx. 120), así que normalizar agrupaciones en la API si el
producto lo requiere.

## Límites transversales (no bajar a SQL)

- **Permisos, grupos y capacidades:** `TenantGuard`, `AuthorizationGuard` y
  Cerbos (`planFilter`) se evalúan en la API; las consultas reciben ids ya
  filtrados. Ningún SQL debe replicar reglas de autorización.
- **Reglas de negocio:** estados que cuentan como ingreso
  (`confirmed`, `checked_in`, `completed`, `no_show`), moneda y redondeos
  siguen en la capa de servicio; los importes son `totalMinor` en `BigInt` y se
  serializan como string.
- **Distancia y geocoding:** cualquier cálculo de cercanía/ranking por
  distancia queda en la API (proveedor de geocoding), no en estas lecturas.
- **Privacidad:** correo/celular se enmascaran en la API; el listado de
  reservas no los incluye.
- **Zona horaria:** los límites de día/mes se calculan con
  `src/common/time/zoned-time.ts` y se pasan como instantes UTC.
- **Aislamiento:** toda prueba usa un esquema `cu_*` de la base
  `reservas_test`; nunca una base existente.

## Pendientes

- Medir aisladamente la consulta de "reservas recientes" y decidir índice o
  ventana (requiere migración, fuera de este encargo).
- Repetir el benchmark en un host con los recursos de producción antes de fijar
  SLOs; los p95 de `consolidado_maestro_sql` y `listado_ciudad_prisma` tienen
  varianza alta con 15 repeticiones.
- Evaluar la variante de subconsultas escalares para el listado por ciudad.
