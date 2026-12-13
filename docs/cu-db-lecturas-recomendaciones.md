# Lecturas del panel CU-DB: mediciones y recomendaciones

Documento de apoyo para las tareas ClickUp `17tj301jq5e` / `f` / `g` / `h` /
`j` / `k`. Registra **mediciones** de las lecturas del panel con volumen
sintético, las **recomendaciones por consulta** y, para cada procedimiento
propuesto, sus **parámetros de entrada** (sede, periodo, estados y límites) y
su **respuesta** columna a columna.

No incluye migraciones, procedimientos definitivos ni cambios de
comportamiento: la fuente ejecutable es `scripts/cu-bench-summary.ts` y este
texto explica qué se midió, cómo se contaron los viajes y qué conviene hacer
después.

## Entorno reproducible

El entorno vive en `scripts/cu-test-env.sh` (PostgreSQL 16 en Docker):

- puerto publicado **solo en `127.0.0.1`** (`127.0.0.1:54347`), nunca `0.0.0.0`;
- contenedor con `--memory 768m`, `--memory-swap 768m`, `--cpus 1`,
  `--pids-limit 256` y `shared_buffers=128MB`, `work_mem=8MB`,
  `maintenance_work_mem=64MB`, `max_connections=25`;
- credenciales aleatorias por arranque en `.cu-test/postgres.env` (0600,
  ignorado por git) y jamás impresas por el script;
- una base `reservas_test` con **un esquema aislado por suite**
  (`cu_<suite>`), de modo que dos suites no comparten tablas ni datos;
- **propiedad verificada** antes de reutilizar o borrar algo: el contenedor y
  el volumen llevan la label `cu-test.owner=<id del checkout>` y `.cu-test/`
  guarda ese id en `.owner`; si el recurso existe y no es de este checkout el
  script se niega (no reutiliza ni elimina recursos ajenos). El volumen se crea
  con `docker volume create` y esas labels, nunca como efecto lateral de `run`;
- `run`, `reset` y `down` comparten el mismo `flock` (`.cu-test/lock` por
  defecto, nunca en `/tmp`): dos suites no compiten por CPU/RAM ni por el mismo
  esquema, y `reset` no puede tirar un esquema mientras corre una suite. El
  lock se rechaza si es un enlace simbólico o de otro usuario;
- `run` se ejecuta con un solo worker:
  `jest --config test/jest-e2e.json --runInBand`;
- `down` elimina primero contenedor y volumen y **solo entonces** borra
  `.cu-test/`: si Docker falla, las credenciales se conservan para reintentar;
- `reset` solo reinicia suites registradas por este checkout y solo el esquema
  anotado en `suite-<nombre>.env` (nunca `public` ni otro esquema, aunque la
  base sea compartida).

```bash
# 1) contenedor efímero
./scripts/cu-test-env.sh up

# 2) esquema aislado por suite (repetible; no toca otras suites)
./scripts/cu-test-env.sh suite smoke
./scripts/cu-test-env.sh suite bench

# 3) migrar + sembrar + verificar constraints dentro de la suite
./scripts/cu-test-env.sh run smoke -- npm run test:e2e

# 4) benchmark de lecturas. `suite` solo crea el esquema vacío: hay que
#    aplicar las migraciones antes de sembrar y medir (siembra 40 sedes /
#    120 canchas / 6.000 jugadores / 201.600 reservas y mide 12 escenarios)
./scripts/cu-test-env.sh run bench -- npx prisma migrate deploy
./scripts/cu-test-env.sh run bench -- npx ts-node scripts/cu-bench-summary.ts all

# 5) inspección y limpieza
./scripts/cu-test-env.sh psql bench
./scripts/cu-test-env.sh reset bench   # borra y recrea solo cu_bench
./scripts/cu-test-env.sh down          # contenedor + volumen + credenciales
```

Variables útiles: `CU_TEST_PORT`, `CU_TEST_MEMORY`, `CU_TEST_CPUS`,
`CU_TEST_LOCK`, `CU_TEST_LOCK_TIMEOUT` y, para el benchmark, `CU_BENCH_*` (ver
cabecera del script). El benchmark trunca tablas, así que exige siempre la base
`reservas_test` y un esquema `cu_<suite>` — `ALLOW_NON_TEST_DATABASE=1` **no**
relaja esa exigencia — y verifica en la conexión (`current_database()` /
`current_schema()`) que el destino real coincide antes de truncar o sembrar.

## Metodología y volumen

- PostgreSQL 16-alpine en Docker limitado a **1 CPU / 768 MB**
  (`shared_buffers=128MB`, `work_mem=8MB`), Node v26.12.1, host Linux con
  16 vCPU / 61 GB **compartido** (load average ≈10 durante la corrida).
- Datos sintéticos: **40 sedes, 120 canchas, 6.000 jugadores, 420 días × 4
  franjas = 201.600 reservas** (`cu_bench`).
- Cada escenario: 3 calentamientos + 15 repeticiones; se reportan p50/p95
  como **mediana de 3 corridas completas** del mismo guion (`run`, sin
  resembrar) para amortiguar el ruido del host.
- **Viajes = consultas efectivas medidas con instrumentación real**, no
  literales: el `PrismaClient` se crea con
  `log: [{ emit: 'event', level: 'query' }]` y un listener cuenta cada
  sentencia que el driver envía a PostgreSQL (operaciones Prisma y
  `$queryRawUnsafe` por igual). `measure()` reinicia el contador antes de
  cada muestra y lo lee cuando la cola de eventos queda estable, de modo que
  cada repetición aporta su propio conteo. El resultado guarda
  `queriesPerSample: { min, p50, max }`; en las tres corridas los doce
  escenarios dieron el mismo conteo en todas las muestras (sin `min ≠ max`).
- Los `SELECT 1` que Prisma manda para validar una conexión del pool se
  cuentan aparte (`connectionPings`) y **no** suman viajes; en estas corridas
  fueron 3 en total.
- Una función SQL invocada en un único `SELECT` cuenta como 1 viaje aunque
  internamente lea varias tablas, porque el cliente hace un solo envío.
- Los planes (`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)`) se guardan en
  `.cu-test/bench-results.json` junto con los resultados crudos.
- **Paridad de conteos por ciudad:** antes de cerrar la corrida, el benchmark
  compara `establishments`, `spaces` y `bookings` por ciudad contra el
  `_count` de Prisma y **falla** si difieren; el resultado queda en
  `checks.cityParity` del JSON. Un SQL que multiplica filas por el fan-out de
  un `LEFT JOIN` no puede colarse como recomendación aunque cronometre bien.

| escenario | viajes | p50 ms | p95 ms |
|---|---:|---:|---:|
| `resumen_mensual_prisma` | 13 | 291,73 | 307,15 |
| `resumen_mensual_funcion` | 1 | 241,75 | 319,83 |
| `clientes_fieles_prisma` | 3 | 5,22 | 5,62 |
| `clientes_fieles_ranking_sql` | 1 | 7,13 | 10,62 |
| `listado_reservas_tenant` | 4 | 3,42 | 4,20 |
| `detalle_reserva_contacto` | 2 | 1,78 | 2,10 |
| `cierre_dia_prisma` | 2 | 1,68 | 1,97 |
| `cierre_dia_agregado_sql` | 1 | 0,66 | 0,83 |
| `consolidado_maestro_bucle` | 80 | 78,66 | 97,03 |
| `consolidado_maestro_sql` | 1 | 4,56 | 37,05 |
| `listado_ciudad_prisma` | 1 | 17,23 | 17,95 |
| `listado_ciudad_sql` | 1 | 16,86 | 17,33 |

Las dos filas de `listado_ciudad_*` son de la campaña posterior al arreglo del
fan-out (3 corridas, load ≈2,5); miden el SQL con las relaciones sumadas por
sede. La variante anterior, que unía `spaces` y `bookings` directo a
`establishments`, medía 568,18 ms de p50 (645,30 de p95) **y multiplicaba las
reservas** por el número de canchas, así que quedó retirada.

Los viajes medidos corrigen los conteos que antes se declaraban a mano: el
panel no hace 9 consultas sino **13** (8 agregados en `Promise.all`, 1 para
nombres de sedes y 4 para cargar relaciones del listado de recientes), el
listado de reservas no hace 1 sino **4** (la principal + `space`, `player` y
`player.profile`), y clientes fieles hace **3** (grupos, usuarios y perfil).

Tiempos de plan de las consultas agregadas propuestas (medianas de las tres
corridas): resumen por estado **14,31 ms** (4.936 bloques); función
experimental **244,52 ms** (10.919 bloques); ranking de clientes **2,87 ms**;
listado de reservas **0,11 ms** (13 bloques); cierre de día **0,08 ms**;
consolidado maestro **15,80 ms** (4.952 bloques); listado ciudad **34,12 ms**
(166 bloques, ya sin el fan-out que costaba 4.921 bloques).

## Recomendaciones por consulta

### 1. Inventario de lecturas y resumen mensual (`17tj301jq5e`, `17tj301jq5f`)

**Hoy:** `DashboardService.getPlatformDashboard`
([dashboard.service.ts:172](/data/work/api-cu-qa/src/modules/dashboard/dashboard.service.ts:172))
lanza 8 consultas en `Promise.all`, una novena para resolver nombres de sedes
`buildTopEstablishments` ([dashboard.service.ts:273](/data/work/api-cu-qa/src/modules/dashboard/dashboard.service.ts:273))
y Prisma añade **4 consultas de relaciones** al cargar `recentBookings`
(`establishment`, `space`, `player`, `player.profile`).
Medido con instrumentación: **13 viajes**, p50 291,73 ms, p95 307,15 ms.

**Hallazgo:** el costo no está en los agregados. La consulta agregada por
estado tarda **14,31 ms** (4.936 bloques); el resto del tiempo lo consume el
listado global de reservas recientes (`ORDER BY created_at DESC, id DESC LIMIT
10`), que con 201.600 filas hace un scan + sort completo al no existir índice
por `created_at`. La función experimental `cu_bench_month_summary` hace todo en
1 viaje y baja el p50 a **241,75 ms**, pero repite ese scan global: plan de
**244,52 ms** y **10.919 bloques** (más del doble), con p95 **319,83 ms** (peor
que el patrón actual). En otras palabras: gana latencia por ahorrar viajes, no
por resolver el cuello de botella, y esconde el costo dentro de la función.

**Recomendación:**

1. Consolidar los agregados del periodo en **una** consulta
   (`GROUP BY status`, `count` del día y `sum(total_minor)` con los estados de
   ingreso) y resolver el top de sedes en otra consulta con `JOIN
   establishments` + `ORDER BY bookings DESC LIMIT 5`. Pasar de 8 agregados a 2.
2. Devolver el listado de recientes en **una** consulta con `JOIN` (como hace
   la función experimental) para eliminar los 4 viajes de relaciones, y **medir
   su costo aislado**; si sigue dominando, evaluar en una tarea posterior con
   migración un índice `(created_at DESC, id DESC)` o acotar la ventana de
   "recientes" al periodo. No se propone índice aquí.
3. **No adoptar** la función monolítica: 1 viaje, pero mismo scan global,
   plan más caro y mezcla agregados con datos de contacto y recientes.

**Procedimiento propuesto** (contrato de lectura; no se despliega en este
encargo):

```sql
cu_dashboard_summary(
  p_establishment_id uuid,       -- NULL = consolidado de plataforma
  p_from timestamptz,            -- inicio del periodo (UTC, inclusive)
  p_to timestamptz,              -- fin del periodo (UTC, exclusivo)
  p_timezone text,               -- zona de la sede para "hoy"
  p_revenue_statuses text[],     -- estados que cuentan como ingreso
  p_recent_limit int             -- tamaño del listado de recientes
) RETURNS jsonb
```

| parámetro | tipo | obligatorio | significado |
|---|---|---|---|
| `p_establishment_id` | `uuid` | sí (puede ser `NULL`) | Sede objetivo. `NULL` solo para consolidado de plataforma; cualquier otro caso lo fija `TenantGuard` y el SQL no lo decide. |
| `p_from` / `p_to` | `timestamptz` | sí | Periodo semiabierto `[p_from, p_to)` en instantes UTC calculados por la API con `zoned-time`. |
| `p_timezone` | `text` | sí | Zona IANA de la sede (`America/Bogota`) para el conteo "hoy"; nunca la zona del servidor. |
| `p_revenue_statuses` | `text[]` | no | Default `{confirmed,checked_in,completed,no_show}`; la API lo pasa explícito. |
| `p_recent_limit` | `int` | no | Default 10; el endpoint no acepta otro valor por ahora. |

| respuesta (clave jsonb) | tipo | contenido |
|---|---|---|
| `bookingsPeriod` | `int` | Reservas del periodo, todos los estados. |
| `today` | `int` | Reservas cuyo `starts_at` cae en el día local de `p_timezone`. |
| `byStatus` | `object` | `{status: count}` del periodo. |
| `revenueMinor` | `text` | Suma de `total_minor` de los estados de ingreso (minor units como string). |
| `currency` | `text` | Moneda de la sede; `COP` solo como default del esquema. |
| `topEstablishments` | `array` | `{id, name, bookings, revenueMinor}` ordenado por `bookings DESC, revenueMinor DESC, name ASC, id ASC`, límite 5. |
| `recentBookings` | `array` | `{id, publicCode, status, startsAt, createdAt, totalMinor, currency, establishment{id,name}, space{id,name}, player{id,displayName}}` ordenado por `created_at DESC, id DESC`, límite `p_recent_limit`. |

**Límites:** `p_establishment_id` nulo exige `platform-admin`; `byStatus` no
filtra autorización; los estados de ingreso y la serialización de importes
siguen en la API; el periodo y el día se calculan fuera del SQL.

### 2. Ranking de clientes fieles (`17tj301jq5g`)

**Hoy:** `CustomersService.list`
([customers.service.ts:41](/data/work/api-cu-qa/src/modules/customers/customers.service.ts:41))
hace un `groupBy playerId` y un `findMany` de usuarios, y Prisma añade una
tercera consulta para el perfil. Medido: **3 viajes**, p50 5,22 ms, p95
5,62 ms.

**Recomendación:** **mantener Prisma**. La variante de una sola consulta SQL
mide p50 **7,13 ms** (plan 2,87 ms): el `JOIN` y el `ORDER BY count(*)` cuestan
más que los dos viajes ahorrados. Si el contrato exige ranking por cantidad de
reservas, conservar los desempates actuales (`bookings_count DESC,
last_booking_at DESC, u.id ASC`) y el `LIMIT 50`; el orden actual por
`playerId` no es "fieles" y debería cambiarse en la capa API, no en SQL.

**Procedimiento propuesto** (solo si el producto pide ranking en una sola
lectura; hoy no se justifica):

```sql
cu_faithful_customers(
  p_establishment_id uuid,          -- sede (obligatoria)
  p_from timestamptz,               -- NULL = histórico
  p_to timestamptz,                 -- NULL = histórico
  p_statuses text[],                -- estados que cuentan
  p_limit int,                      -- 1..50
  p_after_bookings int,             -- cursor: bookings_count previo
  p_after_last timestamptz,         -- cursor: last_booking_at previo
  p_after_user_id uuid              -- cursor: user_id previo
) RETURNS TABLE (
  user_id uuid, display_name text, email text, phone text,
  bookings_count int, last_booking_at timestamptz
)
```

| parámetro | tipo | obligatorio | significado |
|---|---|---|---|
| `p_establishment_id` | `uuid` | sí | Sede; sale del `TenantGuard`, nunca del body. |
| `p_from` / `p_to` | `timestamptz` | no | Periodo `[from, to)`; `NULL` en ambos = histórico completo. |
| `p_statuses` | `text[]` | no | Default `{confirmed,checked_in,completed,no_show}`; decide qué reservas cuentan. |
| `p_limit` | `int` | no | Default 50, máximo 50 (el contrato del endpoint no acepta más). |
| `p_after_*` | cursor | no | Keyset `(bookings_count, last_booking_at, user_id)`; los tres van juntos o ninguno. |

| respuesta | tipo | contenido |
|---|---|---|
| `user_id` | `uuid` | Jugador. |
| `display_name` | `text` | Perfil (puede ser `NULL`). |
| `email` | `text` | Correo; la API lo enmascara si aplica. |
| `phone` | `text` | Celular normalizado; el enmascarado sigue en la API. |
| `bookings_count` | `int` | Reservas del periodo con los estados pedidos. |
| `last_booking_at` | `timestamptz` | Última reserva; desempate. |

**Límites:** el filtro `establishmentId` sale del `TenantGuard`; la visibilidad
por plan/grupo (Cerbos) se aplica en la API y no se delega a SQL; el ranking por
defecto (Prisma) se mantiene aunque exista el procedimiento.

### 3. Listado y detalle de reservas (`17tj301jq5h`)

**Hoy:** listado con cursor keyset en `findBookingListPage`
([bookings.service.ts:623](/data/work/api-cu-qa/src/modules/bookings/bookings.service.ts:623)):
**4 viajes** medidos (la consulta principal + `space`, `player` y
`player.profile`), p50 3,42 ms; el plan de la principal es 0,11 ms. Detalle con
contacto en `getWithPlayerContact`
([bookings.service.ts:654](/data/work/api-cu-qa/src/modules/bookings/bookings.service.ts:654)):
función SQL + re-chequeo de visibilidad, 2 viajes, p50 1,78 ms.

**Recomendación:** **no cambiar el listado** para ahorrar viajes: la consulta
principal usa el índice `(establishment_id, starts_at)` y los 3 viajes de
relaciones cuestan milisegundos. Si en el futuro se quiere 1 solo viaje, la
alternativa es un `SELECT` con `JOIN` a `spaces/users/profiles`, y habría que
medirlo. En el detalle, el segundo viaje es el que aplica el `planFilter` de
Cerbos; 1,78 ms no justifica mover autorización a SQL. Si se quiere 1 viaje, la
alternativa es pasar a la función los `space_id` permitidos ya resueltos por la
API, nunca el plan de Cerbos.

**Procedimiento (ya vigente):**

```sql
get_booking_with_player_contact(
  p_establishment_id uuid,   -- sede del tenant
  p_booking_id uuid          -- reserva
) RETURNS TABLE (... 18 columnas ...)
```

| parámetro | tipo | obligatorio | significado |
|---|---|---|---|
| `p_establishment_id` | `uuid` | sí | Sede; filtra la reserva y evita lecturas cruzadas. |
| `p_booking_id` | `uuid` | sí | Reserva a leer. La función es `STRICT`: con `NULL` no devuelve filas. |

| respuesta | tipo | contenido |
|---|---|---|
| `id, public_code, establishment_id, space_id, player_id, created_by_user_id` | `uuid`/`text` | Identificadores de la reserva. |
| `starts_at, ends_at, expires_at, created_at, updated_at, last_payment_reminder_at, last_payment_link_email_at` | `timestamptz` | Instantes; los límites de día se calculan en la API. |
| `status`, `payment_method` | enum | Estados tipados del esquema. |
| `total_minor` | `bigint` | Importe en minor units; Prisma lo entrega `BigInt` y la API lo serializa como string. |
| `currency` | `text` | Moneda de la reserva. |
| `player_email`, `player_phone` | `text` | Contacto del jugador; `phone` normalizado, `NULL` si está vacío. Se enmascara en la API. |

**Variante opcional de 1 viaje** (no implementada): añadir
`p_allowed_space_ids uuid[]` y filtrar `b.space_id = ANY(p_allowed_space_ids)`
con la lista ya resuelta por la API. El `planFilter` de Cerbos se sigue
evaluando fuera del SQL.

**Límites:** correo y celular se enmascaran en la API
(`maskPhoneForReport`); la función solo devuelve filas del tenant y el
`planFilter` se sigue evaluando en la API.

### 4. Cierre de día (`17tj301jq5j`)

**Hoy:** `DayCloseService` lee la sede y luego todas las reservas del día para
resumir en memoria ([day-close.service.ts:224](/data/work/api-cu-qa/src/modules/bookings/day-close.service.ts:224)).
Medido: 2 viajes, p50 1,68 ms; el agregado SQL equivalente: 1 viaje, 0,66 ms
(plan 0,08 ms), **2,5× menos**.

**Recomendación:** adoptar el **agregado por cancha** (`GROUP BY space_id` con
`FILTER` por estado) cuando el cierre se haga sobre días con muchas reservas.
Ganancia medida 2,5× y 1 viaje; el límite de tiempo es la zona horaria: los
instantes `[dayStart, dayEnd)` se calculan en la API con `zoned-time` y se
pasan como parámetros, nunca `date_trunc` con la zona del servidor.

**Procedimiento propuesto:**

```sql
cu_day_close_summary(
  p_establishment_id uuid,       -- sede cerrada
  p_day_start timestamptz,       -- inicio del día local (UTC, inclusive)
  p_day_end timestamptz,         -- fin del día local (UTC, exclusivo)
  p_revenue_statuses text[]      -- estados que cuentan como ingreso
) RETURNS TABLE (
  space_id uuid, bookings_count int, no_show_count int,
  cancelled_count int, revenue_minor text
)
```

| parámetro | tipo | obligatorio | significado |
|---|---|---|---|
| `p_establishment_id` | `uuid` | sí | Sede del cierre; el tenant lo fija el guard. |
| `p_day_start` / `p_day_end` | `timestamptz` | sí | Día local de la sede como rango semiabierto en UTC; se calcula con `zoned-time`, no en SQL. |
| `p_revenue_statuses` | `text[]` | no | Default `{confirmed,checked_in,completed,no_show}`; solo afecta al importe. |

| respuesta | tipo | contenido |
|---|---|---|
| `space_id` | `uuid` | Cancha; una fila por cancha con reservas en el día. |
| `bookings_count` | `int` | Reservas con estado de ingreso. |
| `no_show_count` | `int` | `status = no_show`. |
| `cancelled_count` | `int` | `status = cancelled`. |
| `revenue_minor` | `text` | Suma de `total_minor` de los estados de ingreso (string para no perder precisión). |

Orden: `space_id ASC`. Los totales del cierre se suman en la API sobre estas
filas; el SQL no los duplica.

**Límites:** el cierre es escritura idempotente por `(establishment_id, date)`
y sigue en una transacción Prisma; esta propuesta solo cambia la lectura.

### 5. Consolidado maestro (`17tj301jq5k`)

**Hoy (patrón medido):** bucle de 2 consultas por sede = **80 viajes**, p50
78,66 ms. Una sola consulta agregada con `JOIN establishments` devuelve las 40
filas en **4,56 ms** (plan 15,80 ms), **~17× menos** y 1 viaje.

**Recomendación:** implementar el consolidado como **una** consulta agregada
por sede y periodo (`GROUP BY e.id, e.name, e.city`), con `ORDER BY bookings
DESC, e.name ASC` y paginación (`limit`/`offset` o cursor por nombre) para que
el costo no crezca con el número de sedes. Cuidado con el p95 (37,05 ms): hay
muestras con pausas del host y conviene medir con más repeticiones antes de
fijar un SLO.

**Procedimiento propuesto:**

```sql
cu_master_consolidation(
  p_from timestamptz,                 -- inicio del periodo (UTC, inclusive)
  p_to timestamptz,                   -- fin del periodo (UTC, exclusivo)
  p_establishment_ids uuid[],         -- NULL = todas; lista = subconjunto permitido
  p_revenue_statuses text[],          -- estados que cuentan como ingreso
  p_limit int,                        -- tamaño de página (1..200)
  p_after_bookings int,               -- cursor: bookings previo
  p_after_name text                   -- cursor: name previo
) RETURNS TABLE (
  establishment_id uuid, name text, city text, bookings int,
  completed int, no_show int, cancelled int, revenue_minor text
)
```

| parámetro | tipo | obligatorio | significado |
|---|---|---|---|
| `p_from` / `p_to` | `timestamptz` | sí | Periodo semiabierto del consolidado; los extremos los calcula la API. |
| `p_establishment_ids` | `uuid[]` | no | `NULL` = todas las sedes (platform-admin). Con alcance restringido, la API resuelve la lista y la pasa así; el SQL no evalúa Cerbos. |
| `p_revenue_statuses` | `text[]` | no | Default `{confirmed,checked_in,completed,no_show}`; solo afecta a `revenue_minor`. |
| `p_limit` | `int` | no | Default 50, máximo 200. |
| `p_after_bookings` / `p_after_name` | cursor | no | Keyset `(bookings DESC, name ASC)`; van juntos o ninguno. |

| respuesta | tipo | contenido |
|---|---|---|
| `establishment_id`, `name`, `city` | `uuid`/`text` | Sede (`city` puede ser `NULL`). |
| `bookings` | `int` | Reservas del periodo, todos los estados. |
| `completed`, `no_show`, `cancelled` | `int` | Conteos por estado. |
| `revenue_minor` | `text` | Suma de `total_minor` de los estados de ingreso. |

Orden: `bookings DESC, name ASC` (el `id` cierra empates). No incluye fila de
totales: la API los agrega si el producto los pide.

**Límites:** solo `platform-admin` (permiso `establishment:read` a nivel
plataforma) o la lista de sedes que la API resuelva; el SQL nunca recibe reglas
de Cerbos. Reglas de negocio (estados que cuentan como ingreso, moneda) siguen
en la API.

### 6. Listado por ciudad (`17tj301jq5k`)

**Hoy:** no existe endpoint de listado por ciudad; se midieron dos formas de
implementarlo. Prisma con `_count` de relaciones: 1 viaje, **17,23 ms** (p95
17,95 ms). El primer SQL unía `LEFT JOIN spaces` + `LEFT JOIN bookings` directo
a `establishments`: además de tardar **568,18 ms** (plan 739,83 ms, 4.921
bloques) por el fan-out de filas, **multiplicaba las reservas** —`count(b.id)`
cuenta cada reserva una vez por cancha, así que una sede con tres canchas y una
reserva reportaba 3—; quedó retirado.

El SQL que mide el benchmark ahora suma cada relación **por sede antes de
unir** (`LEFT JOIN (SELECT establishment_id, count(*)::int AS spaces FROM
spaces GROUP BY establishment_id)` y el equivalente de `bookings`): 1 viaje,
**16,86 ms** (p95 17,33 ms; plan **34,12 ms**, 166 bloques), a la par con
Prisma y ~30× menos bloques que el join con fan-out. Los tres conteos por
ciudad coinciden con el `_count` de Prisma; la corrida falla si no
(`checks.cityParity`).

**Recomendación:** si se implementa, hacerlo con Prisma `_count` o con este SQL
agregado por sede, **nunca con el join directo**. Cualquiera de las dos
variantes debe conservar la paridad `establishments` / `spaces` / `bookings`
contra Prisma; alternativa: vista/materialized view mantenida por la tarea de
consolidado, fuera de este alcance.

**Procedimiento propuesto** (solo si el producto exige hacerlo en SQL; la
variante recomendada es Prisma `_count`):

```sql
cu_city_listing(
  p_only_active boolean        -- true = solo sedes activas
) RETURNS TABLE (
  city text, establishments int, spaces int, bookings int
)
```

| parámetro | tipo | obligatorio | significado |
|---|---|---|---|
| `p_only_active` | `boolean` | no | Default `true`: filtra `establishments.status = 'active'`. La visibilidad por permisos no va aquí. |

| respuesta | tipo | contenido |
|---|---|---|
| `city` | `text` | Ciudad normalizada en la API; `NULL` se agrupa como `(sin ciudad)`. |
| `establishments` | `int` | Sedes de la ciudad que cumplen el filtro. |
| `spaces` | `int` | Canchas de esas sedes. |
| `bookings` | `int` | Reservas de esas sedes (todos los estados). |

Orden: `bookings DESC, city ASC`. Implementación sugerida: agregados por sede
antes de unir (el escenario medido), o subconsultas escalares por sede; nunca
`LEFT JOIN` directo con fan-out.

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
  SLOs: el host de pruebas es compartido y en estas corridas el load average
  ronda 10, así que los p95 (sobre todo `consolidado_maestro_sql`) tienen
  varianza alta incluso con la mediana de 3 corridas.
- El listado por ciudad ya se mide con las relaciones sumadas por sede y con
  paridad de conteos contra Prisma; sus p50/p95 de la campaña posterior al
  arreglo fueron bajos y estables (17,23 / 17,95 ms en Prisma y 16,86 / 17,33 ms
  en SQL), así que no quedan como escenario de varianza alta.
- Si se adopta alguno de los procedimientos propuestos, validar su firma
  (parámetros y columnas de respuesta) contra el contrato final del endpoint y
  medir de nuevo con el `EXPLAIN` del plan real, no con el equivalente
  reducido que usa el benchmark.
