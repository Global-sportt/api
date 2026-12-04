# Observación histórica de mutación por archivo

Medición real, no estimada, del score de mutación de los archivos de
`stryker.nightly.conf.json`. El workflow `Mutación (nightly)` lanza un job por
archivo con `scripts/mutation-nightly.ts --file <ruta>`; cada job publica
`nightly.json` (Stryker completo) y `nightly-summary.json` (resumen con tiempo,
totales y score). Este documento reúne dos mediciones históricas —la de
`8b60387`, tomada durante el CI de #64, y la de `develop` (`a7c9fc9`)— para
dimensionar el universo y ver la evolución observada.

> **No son una línea base limpia ni una referencia para fijar umbrales.** Ambos
> runs usaron `--incremental` y no registraron cuántos mutantes se reutilizaron
> del informe anterior. Los scores y tiempos de las tablas son observaciones
> históricas; para una referencia limpia hay que repetir la matriz con
> `fresh=true` y anotar ese run.

## Metadatos

| Campo | Valor |
|---|---|
| Fecha de la medición (UTC) | 2026-12-04 |
| Stryker | 10.1.1 (`@stryker-mutator/core` y `@stryker-mutator/jest-runner` 10.1.1) |
| Runner | Jest 30.5.2, `coverageAnalysis: perTest`, `enableFindRelatedTests: true`, `maxWorkers: 1` |
| Config | `stryker.nightly.conf.json` — `concurrency: 1`, `timeoutMS: 20000`, `ignoreStatic: false`, `thresholds: {high: 80, low: 60, break: null}` |
| Workflow | `.github/workflows/mutation-nightly.yml` — matriz derivada de `mutate` (18 rutas), `max-parallel: 4`, `timeout-minutes: 90` por job |
| Script | `scripts/mutation-nightly.ts --file <ruta>`; artefactos `reports/mutation/nightly.json` y `nightly-summary.json` |
| TypeScript | 5.9.3 (`ts-jest` 29.4.15) |

Definiciones usadas en las tablas:

- **Score total** = `(killed + timeout) / (killed + survived + timeout + noCoverage)`.
  Un timeout cuenta como detectado; los mutantes con error de ejecución o
  compilación (`RuntimeError`/`CompileError`) son inválidos y quedan fuera del
  denominador.
- **Score cubierto** = `(killed + timeout) / (killed + survived + timeout)`;
  excluye `NoCoverage`.
- **Timeout/errores** = `timeout + runtimeError + compileError`. Un timeout
  cuenta como detectado en el score, pero se muestra aparte porque suele ser un
  test que cuelga, no una aserción.
- **min/mutante (promedio)** = `durationSeconds / 60 / mutants`. Es el promedio
  de la corrida completa, no el coste de ejecutar cada mutante: el workflow
  restaura `nightly.incremental.json` y Stryker puede reutilizar veredictos ya
  medidos. Para comparar costes de ejecución hay que medir sin caché
  (`fresh=true` en el workflow o `--no-incremental` en el script).
- **Tiempo** es el del job de Stryker (medición + arranque de Jest), no el reloj
  de pared de la corrida: con `max-parallel: 4`, la suma de la columna no es la
  duración del workflow.
- **Spec atribuido (aprox.)** = spec que acumula más segundos de mutante según
  `killedBy`. No es necesariamente el spec más lento: `duration` mide la
  ejecución del mutante, no el test que lo mata; si un spec lento corre antes y
  otro rápido mata el mutante, el tiempo se atribuye al segundo. Es una
  aproximación de coste dentro del job, no una medición aislada del spec.

## Medición 1 — `8b60387` (CI de #64, con caché incremental)

`develop` + cambios CI de #64. Run [47229819368](https://github.com/Global-sportt/api/actions/runs/47229819368),
evento `pull_request` (label `mutation-nightly`), creado el 2026-12-03 a las 23:42 UTC, head `8b603879fdace582dfcac1ecefeefa5a0347e687`, base `4120217`.
18/18 artefactos con `status: ok`; suma de tiempos 46m39s.

| Archivo | Tiempo | Mutantes | Matados | Superviv. | Sin cob. | Timeout/err. | Score total | Score cubierto | min/mutante | Spec propio (líneas) | Spec atribuido (aprox.) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|
| `src/common/authz/authorization.guard.ts` | 4m39s | 183 | 175 | 8 | 0 | 0 | 95,6 % | 95,6 % | 0,025 | `authorization.guard.spec.ts` (1109 L) | `authorization.guard.spec.ts` (100 % del tiempo) |
| `src/modules/bookings/bookings.service.ts` | 17m50s | 675 | 528 | 122 | 24 | 1 | 78,4 % | 81,3 % | 0,026 | `bookings.service.spec.ts` (2434 L) | `bookings.service.spec.ts` (89 % del tiempo) |
| `src/modules/bookings/booking-notices.service.ts` | 4m22s | 173 | 163 | 9 | 1 | 0 | 94,2 % | 94,8 % | 0,025 | `booking-notices.service.spec.ts` (672 L) | `booking-notices.service.spec.ts` (100 % del tiempo) |
| `src/modules/bookings/day-close.service.ts` | 2m35s | 234 | 138 | 93 | 3 | 0 | 59,0 % | 59,7 % | 0,011 | `day-close.service.spec.ts` (589 L) | `day-close.service.spec.ts` (52 % del tiempo) |
| `src/modules/bookings/booking-notifications.service.ts` | 0m39s | 45 | 43 | 1 | 1 | 0 | 95,6 % | 97,7 % | 0,014 | `booking-notifications.service.spec.ts` (177 L) | `booking-notifications.service.spec.ts` (100 % del tiempo) |
| `src/modules/bookings/bookings-expiry.service.ts` | 0m07s | 32 | 23 | 0 | 9 | 0 | 71,9 % | 100,0 % | 0,004 | `bookings-expiry.service.spec.ts` (92 L) | `bookings-expiry.service.spec.ts` (100 % del tiempo) |
| `src/modules/bookings/booking-errors.ts` | 1m51s | 100 | 72 | 28 | 0 | 0 | 72,0 % | 72,0 % | 0,019 | `booking-errors.spec.ts` (71 L) | `bookings.service.spec.ts` (86 % del tiempo) |
| `src/modules/bookings/booking-idempotency.ts` | 0m25s | 36 | 22 | 12 | 2 | 0 | 61,1 % | 64,7 % | 0,012 | `booking-idempotency.spec.ts` (90 L) | `bookings.service.spec.ts` (69 % del tiempo) |
| `src/modules/bookings/booking-state.ts` | 0m36s | 54 | 47 | 7 | 0 | 0 | 87,0 % | 87,0 % | 0,011 | `booking-state.spec.ts` (98 L) | `booking-state.spec.ts` (57 % del tiempo) |
| `src/modules/bookings/booking-slot.ts` | 0m31s | 44 | 43 | 1 | 0 | 0 | 97,7 % | 97,7 % | 0,012 | `booking-slot.spec.ts` (134 L) | `bookings.service.spec.ts` (63 % del tiempo) |
| `src/modules/bookings/booking.constants.ts` | 0m12s | 14 | 11 | 3 | 0 | 0 | 78,6 % | 78,6 % | 0,014 | `booking.constants.spec.ts` (21 L) | `booking.constants.spec.ts` (100 % del tiempo) |
| `src/modules/bookings/bookings.controller.ts` | 0m06s | 20 | 3 | 0 | 17 | 0 | 15,0 % | 100,0 % | 0,005 | `bookings.controller.spec.ts` (151 L) | `bookings.controller.spec.ts` (100 % del tiempo) |
| `src/modules/bookings/booking-notices.controller.ts` | 0m05s | 1 | 1 | 0 | 0 | 0 | 100,0 % | 100,0 % | 0,083 | `booking-notices.controller.spec.ts` (90 L) | `booking-notices.controller.spec.ts` (100 % del tiempo) |
| `src/modules/bookings/dto/agenda-query.dto.ts` | 0m12s | 8 | 0 | 8 | 0 | 0 | 0,0 % | 0,0 % | 0,025 | — | sin spec propio (0 matados) |
| `src/modules/bookings/dto/list-bookings-query.dto.ts` | 0m09s | 8 | 0 | 8 | 0 | 0 | 0,0 % | 0,0 % | 0,019 | — | sin spec propio (0 matados) |
| `src/modules/establishments/establishments.service.ts` | 9m18s | 666 | 431 | 192 | 43 | 0 | 64,7 % | 69,2 % | 0,014 | `establishments.service.spec.ts` (1285 L) | `establishments.service.spec.ts` (100 % del tiempo) |
| `src/modules/card-payments/card-payments.service.ts` | 2m47s | 434 | 219 | 211 | 4 | 0 | 50,5 % | 50,9 % | 0,006 | `card-payments.service.spec.ts` (776 L) | `card-payments.service.spec.ts` (100 % del tiempo) |
| `src/modules/auth/services/oauth.service.ts` | 0m15s | 367 | 20 | 23 | 324 | 0 | 5,4 % | 46,5 % | 0,001 | `oauth.service.spec.ts` (88 L) | `oauth.service.spec.ts` (100 % del tiempo) |
| **18 archivos** | **46m39s** | **3094** | **1939** | **726** | **428** | **1** | **62,7 %** | **72,8 %** | **0,015** | — | — |

## Medición 2 — `develop` (`a7c9fc9`, con caché incremental)

Run [47257270897](https://github.com/Global-sportt/api/actions/runs/47257270897),
`workflow_dispatch` sobre `develop`, creado el 2026-12-04 a las 03:11 UTC, head `a7c9fc9750ff85d8368d24de4cb3c4470e268587` (merge de #63, con #62 y #64
dentro). 18/18 artefactos con `status: ok`; suma de tiempos 50m34s.

| Archivo | Tiempo | Mutantes | Matados | Superviv. | Sin cob. | Timeout/err. | Score total | Score cubierto | min/mutante | Spec propio (líneas) | Spec atribuido (aprox.) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|
| `src/common/authz/authorization.guard.ts` | 4m02s | 183 | 175 | 8 | 0 | 0 | 95,6 % | 95,6 % | 0,022 | `authorization.guard.spec.ts` (1109 L) | `authorization.guard.spec.ts` (100 % del tiempo) |
| `src/modules/bookings/bookings.service.ts` | 23m33s | 875 | 620 | 216 | 38 | 1 | 71,0 % | 74,2 % | 0,027 | `bookings.service.spec.ts` (2909 L) | `bookings.service.spec.ts` (91 % del tiempo) |
| `src/modules/bookings/booking-notices.service.ts` | 3m01s | 173 | 163 | 9 | 1 | 0 | 94,2 % | 94,8 % | 0,017 | `booking-notices.service.spec.ts` (672 L) | `booking-notices.service.spec.ts` (100 % del tiempo) |
| `src/modules/bookings/day-close.service.ts` | 3m30s | 234 | 138 | 93 | 3 | 0 | 59,0 % | 59,7 % | 0,015 | `day-close.service.spec.ts` (589 L) | `day-close.service.spec.ts` (53 % del tiempo) |
| `src/modules/bookings/booking-notifications.service.ts` | 0m56s | 128 | 92 | 23 | 13 | 0 | 71,9 % | 80,0 % | 0,007 | `booking-notifications.service.spec.ts` (315 L) | `booking-notifications.service.spec.ts` (81 % del tiempo) |
| `src/modules/bookings/bookings-expiry.service.ts` | 0m06s | 32 | 23 | 0 | 9 | 0 | 71,9 % | 100,0 % | 0,003 | `bookings-expiry.service.spec.ts` (92 L) | `bookings-expiry.service.spec.ts` (100 % del tiempo) |
| `src/modules/bookings/booking-errors.ts` | 1m59s | 100 | 72 | 28 | 0 | 0 | 72,0 % | 72,0 % | 0,02 | `booking-errors.spec.ts` (71 L) | `bookings.service.spec.ts` (88 % del tiempo) |
| `src/modules/bookings/booking-idempotency.ts` | 0m17s | 36 | 22 | 12 | 2 | 0 | 61,1 % | 64,7 % | 0,008 | `booking-idempotency.spec.ts` (90 L) | `bookings.service.spec.ts` (71 % del tiempo) |
| `src/modules/bookings/booking-state.ts` | 0m49s | 54 | 47 | 7 | 0 | 0 | 87,0 % | 87,0 % | 0,015 | `booking-state.spec.ts` (98 L) | `booking-state.spec.ts` (52 % del tiempo) |
| `src/modules/bookings/booking-slot.ts` | 0m43s | 44 | 43 | 1 | 0 | 0 | 97,7 % | 97,7 % | 0,016 | `booking-slot.spec.ts` (134 L) | `bookings.service.spec.ts` (64 % del tiempo) |
| `src/modules/bookings/booking.constants.ts` | 0m29s | 20 | 17 | 3 | 0 | 0 | 85,0 % | 85,0 % | 0,024 | `booking.constants.spec.ts` (21 L) | `bookings.service.spec.ts` (99 % del tiempo) |
| `src/modules/bookings/bookings.controller.ts` | 0m11s | 23 | 4 | 0 | 19 | 0 | 17,4 % | 100,0 % | 0,008 | `bookings.controller.spec.ts` (199 L) | `bookings.controller.spec.ts` (100 % del tiempo) |
| `src/modules/bookings/booking-notices.controller.ts` | 0m06s | 1 | 1 | 0 | 0 | 0 | 100,0 % | 100,0 % | 0,1 | `booking-notices.controller.spec.ts` (90 L) | `booking-notices.controller.spec.ts` (100 % del tiempo) |
| `src/modules/bookings/dto/agenda-query.dto.ts` | 0m09s | 8 | 0 | 8 | 0 | 0 | 0,0 % | 0,0 % | 0,019 | — | sin spec propio (0 matados) |
| `src/modules/bookings/dto/list-bookings-query.dto.ts` | 0m13s | 8 | 0 | 8 | 0 | 0 | 0,0 % | 0,0 % | 0,027 | — | sin spec propio (0 matados) |
| `src/modules/establishments/establishments.service.ts` | 7m42s | 673 | 433 | 194 | 46 | 0 | 64,3 % | 69,1 % | 0,011 | `establishments.service.spec.ts` (1285 L) | `establishments.service.spec.ts` (100 % del tiempo) |
| `src/modules/card-payments/card-payments.service.ts` | 2m34s | 434 | 219 | 211 | 4 | 0 | 50,5 % | 50,9 % | 0,006 | `card-payments.service.spec.ts` (776 L) | `card-payments.service.spec.ts` (100 % del tiempo) |
| `src/modules/auth/services/oauth.service.ts` | 0m14s | 367 | 20 | 23 | 324 | 0 | 5,4 % | 46,5 % | 0,001 | `oauth.service.spec.ts` (88 L) | `oauth.service.spec.ts` (100 % del tiempo) |
| **18 archivos** | **50m34s** | **3393** | **2089** | **844** | **459** | **1** | **61,6 %** | **71,2 %** | **0,015** | — | — |

## Comparación entre las dos mediciones

La medición de `8b60387` se tomó antes de que #62 entrara en `develop`; la de
`a7c9fc9` ya incluye #62 (+400 líneas en `bookings.service.ts`, notificaciones y
recordatorios de pago). La diferencia entre ambas es el efecto de ese cambio
sobre el mismo conjunto de archivos, no una proyección.

| Concepto | `8b60387` | `a7c9fc9` |
|---|---:|---:|
| Archivos medidos | 18 | 18 |
| Mutantes | 3.094 | 3.393 |
| Score total | 62,7 % | 61,6 % |
| Score cubierto | 72,8 % | 71,2 % |
| `bookings.service.ts` mutantes | 675 | 875 |
| `bookings.service.ts` score total | 78,4 % | 71,0 % |
| `bookings.service.ts` tiempo | 17m50s | 23m33s |

Los archivos que #62 añadió (`src/modules/bookings/payment-reminder-message.ts`,
`src/common/privacy/mask-phone.ts` y cuatro DTOs) **no están en `mutate`**, así
que ningún job los mide: sus mutantes no existen en los artefactos y no se
pueden contar sin añadirlos a la matriz y repetir la corrida. El cambio de
`bookings.service.ts` sí es medible y está en la tabla siguiente.

### Cambio entre `8b60387` y `a7c9fc9`

Solo aparecen los archivos con algún cambio en mutantes o score; el tiempo se
incluye como contexto.

| Archivo | Mutantes | Score total | Tiempo |
|---|---:|---:|---:|
| `src/modules/bookings/bookings.service.ts` | 675 → 875 (+200) | 78,4 % → 71,0 % (−7,4 pp) | 17m50s → 23m33s (+5m43s) |
| `src/modules/bookings/booking-notifications.service.ts` | 45 → 128 (+83) | 95,6 % → 71,9 % (−23,7 pp) | 0m39s → 0m56s (+17s) |
| `src/modules/bookings/booking.constants.ts` | 14 → 20 (+6) | 78,6 % → 85,0 % (+6,4 pp) | 0m12s → 0m29s (+17s) |
| `src/modules/bookings/bookings.controller.ts` | 20 → 23 (+3) | 15,0 % → 17,4 % (+2,4 pp) | 0m06s → 0m11s (+5s) |
| `src/modules/establishments/establishments.service.ts` | 666 → 673 (+7) | 64,7 % → 64,3 % (−0,4 pp) | 9m18s → 7m42s (−1m36s) |

## Archivos fuera de la matriz

Tres archivos no se miden porque no tienen spec unitario: solo los cubre el e2e
y Stryker aborta con `No tests were found` al no encontrar tests relacionados
(`enableFindRelatedTests`). El commit `62fdf1e` los sacó de `mutate` y los dejó
documentados en `docs/quality-gate.md`.

| Archivo | Motivo | Estado |
|---|---|---|
| `src/modules/bookings/day-close.controller.ts` | sin spec unitario; solo e2e | fuera de la matriz |
| `src/modules/bookings/dto/day-close.dto.ts` | sin spec unitario; solo e2e | fuera de la matriz |
| `src/modules/auth/services/auth.service.ts` | sin spec unitario; solo e2e | fuera de la matriz |

La línea base de 2026-12-01 en `docs/quality-gate.md` sí les daba número
(5 y 8 mutantes en los dos primeros); esos valores no son comparables con estas
tablas porque no hay job que los reproduzca.

## Lectura

- `bookings.service.ts` concentra el coste y la caída: +200 mutantes por #62 y
  71,0 % en `a7c9fc9` (78,4 % en `8b60387`), con 216
  supervivientes y 38 sin cobertura. Es el archivo que decide el agregado.
- `booking-notifications.service.ts` es la otra regresión de #62: pasa de 45 a
  128 mutantes y de 95,6 % a 71,9 %; 13 de
  los mutantes nuevos ni se ejecutan y 23 sobreviven.
- `establishments.service.ts` (64,3 %) y `card-payments.service.ts`
  (50,5 %) son las otras dos brechas grandes.
- `oauth.service.ts` es el caso extremo de cobertura: 324 de
  367 mutantes sin cobertura con un spec de 88 líneas.
- En los controladores casi todo el score se pierde por `NoCoverage`
  (19 mutantes): el e2e los ejecuta, pero Stryker solo corre specs
  unitarios.
- `day-close.service.ts` (59,0 %) es la brecha funcional: sobreviven el cierre
  diario y la reapertura.
- El único error de las dos corridas es un timeout en `bookings.service.ts`
  (uno en cada medición); cuenta como detectado en el score.
- En archivos pequeños el spec atribuido puede ser `bookings.service.spec.ts`:
  su suite mata unos pocos mutantes de ese archivo y arrastra el tiempo del job.
  Es una medida de coste del job, no del spec aislado.

## Cómo repetir

Medir un archivo suelto (mismo comando que ejecuta el workflow en cada job):

```bash
npx ts-node scripts/mutation-nightly.ts --file src/modules/bookings/booking-slot.ts
```

Para una medición sin caché, añade `--no-incremental`. El script omite
`incrementalFile` y no pasa `--incremental` a Stryker:

```bash
npx ts-node scripts/mutation-nightly.ts \
  --file src/modules/bookings/booking-slot.ts --no-incremental
```

El workflow restaura `reports/mutation/nightly.incremental.json` con una clave
que combina el hash del archivo mutado, `stryker.nightly.conf.json` y
`package-lock.json`. Un cambio en un helper o en un test no invalida esa clave,
así que una corrida normal puede reutilizar veredictos medidos antes del cambio
y alterar el score. **Un comparativo solo es válido si la corrida se hizo sin
caché.** Para eso el `workflow_dispatch` tiene la entrada `fresh`:

```bash
gh workflow run mutation-nightly.yml --ref develop -f fresh=true
```

Lanzar la matriz completa sin caché y bajar los artefactos. No omitas
`fresh=true` para una comparación: el comando por defecto reutiliza la caché.

```bash
gh workflow run mutation-nightly.yml --ref develop -f fresh=true
gh run list --workflow mutation-nightly.yml --event workflow_dispatch --limit 5
gh run view <run-id> --json headSha,status,conclusion,jobs
RUN_DIR="$(mktemp -d /tmp/mutation-run.XXXXXX)"
gh run download <run-id> -D "$RUN_DIR"
```

Usa un directorio vacío por corrida (`mktemp -d`); no reutilices
`/tmp/mutation-run`, porque `gh run download` no borra summaries de una corrida
anterior y el agregado podría mezclar objetivos de runs distintos.

Agregar la tabla (los 18 `nightly-summary.json`, uno por job). Antes de sumar,
el comando exige que estén todos los objetivos de `stryker.nightly.conf.json`,
que cada summary venga sin caché (`incremental: false`) y que todos tengan
`status: "ok"`; si algo falla, aborta sin emitir `TOTAL`. La última fila suma los
contadores y calcula los scores globales a partir de esas sumas; no promedia los
scores por archivo:

```bash
jq -s --slurpfile cfg stryker.nightly.conf.json '
  def pct($n; $d): if $d == 0 then null else (($n * 1000 / $d | round) / 10) end;
  map({file, status, incremental, durationSeconds, minutesPerMutant, totals,
    totalScore, coveredScore})
  | sort_by(.file) as $rows
  | ($cfg[0].mutate | sort) as $expected
  | ($rows | map(.file) | sort) as $actual
  | if $actual != $expected then
      error("Summaries incompletos: se esperaban \($expected | length) archivos y hay \($actual | length)")
    else $rows end
  | if any(.[]; .incremental != false) then
      error("Hay summaries con caché incremental; repetir con fresh=true")
    else . end
  | if any(.[]; .status != "ok") then
      error("Hay summaries con status distinto de ok; revisar el run")
    else . end
  | ($rows | reduce .[] as $r (
      {mutants:0,killed:0,survived:0,noCoverage:0,timeout:0,runtimeError:0,compileError:0};
      .mutants += $r.totals.mutants
      | .killed += $r.totals.killed
      | .survived += $r.totals.survived
      | .noCoverage += $r.totals.noCoverage
      | .timeout += $r.totals.timeout
      | .runtimeError += $r.totals.runtimeError
      | .compileError += $r.totals.compileError
    )) as $t
  | $rows + [{
      file: "TOTAL",
      status: "ok",
      durationSeconds: ($rows | map(.durationSeconds) | add),
      totals: $t,
      totalScore: pct($t.killed + $t.timeout;
        $t.killed + $t.survived + $t.timeout + $t.noCoverage),
      coveredScore: pct($t.killed + $t.timeout;
        $t.killed + $t.survived + $t.timeout),
      minutesPerMutant: (if $t.mutants == 0 then null
        else (($rows | map(.durationSeconds) | add) / 60 / $t.mutants) end)
    }]
' "$RUN_DIR"/mutation-*/nightly-summary.json
```

El `headSha` de la corrida es el SHA que hay que anotar en la tabla: si `develop`
avanzó después, la medición ya no corresponde a `develop` y hay que repetirla.

### Columnas de specs

`Spec propio (líneas)` no sale de Stryker: es `wc -l` del spec que la tabla
nombra, leído en el commit medido. Por ejemplo:

```bash
git show a7c9fc9:src/modules/bookings/bookings.service.spec.ts | wc -l
```

`Spec atribuido (aprox.)` se calcula desde `nightly.json`. Se mapea cada id de
`killedBy` al spec dueño del test usando `testFiles`; se suma la `duration` de
los mutantes matados por spec (repartida entre varios `killedBy` si los hubiera,
para no contarla dos veces) y se divide entre la duración total de los mutantes
matados de ese archivo:

```bash
jq '
  (.testFiles | to_entries
    | map(.key as $spec | .value.tests[] | {key: .id, value: $spec})
    | from_entries) as $id2spec
  | .files | keys[0] as $source
  | .[$source].mutants
  | map(select(.status == "Killed"))
  | map({duration: (.duration // 0),
      specs: [.killedBy[] | $id2spec[.] | select(. != null)]})
  | map(select(.specs | length > 0))
  | (map(.duration) | add) as $total
  | [ .[] | . as $m | $m.specs[]
      | {spec: ., duration: ($m.duration / ($m.specs | length))} ]
  | group_by(.spec)
  | map({spec: .[0].spec, duration: (map(.duration) | add)})
  | map(. + {percent: ((.duration / $total) * 1000 | round / 10)})
  | sort_by(-.duration)
  | {file: $source, top: .[0]}
' /tmp/mutation-run/mutation-*/nightly.json
```

El resultado trae el spec con más tiempo atribuido y su porcentaje sobre los
mutantes matados. No es una medición aislada del spec: `duration` mide la
ejecución del mutante y el tiempo se asigna al test que finalmente lo mata.
