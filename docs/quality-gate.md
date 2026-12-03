# Quality Gate de SonarCloud

Política de calidad del repo, valores, evidencia que los sustenta y cómo
aplicarla/verificarla. La fuente de verdad ejecutable es
`scripts/sonar-quality-gate.ts`; este documento explica el porqué y el estado.

- **Proyecto:** `Global-sportt_api` (organización `global-sportt`)
- **Gate objetivo:** `Reservas way` (copia de `Sonar way` + cobertura de ramas)
- **Gate efectiva hoy:** `Sonar way` — el plan actual no permite asignar gates
  personalizadas (ver [Plan y límite](#plan-y-límite))
- **Base teórica:** Clean as You Code — se bloquea el código *nuevo* sucio, no
  se exige limpiar de golpe el histórico.

## Qué se mide hoy (base)

`lcov` unitario de `develop` (`c7341f0`), corrida limpia del 2026-12-01:
**44 suites, 376 pruebas en verde, 2 skipped**.

```bash
env -u DATABASE_URL npx jest --runInBand --coverage --coverageReporters=lcov
```

| Módulo | Líneas | Ramas |
|---|---:|---:|
| `src/modules/auth` | 28,6 % (226/789) | 16,3 % (55/337) |
| `src/modules/spaces` | 52,9 % (274/518) | 53,9 % (151/280) |
| `src/modules/bookings` | 78,3 % (585/747) | 66,5 % (234/352) |
| `src/common/authz` | 81,0 % (350/432) | 77,5 % (234/302) |
| `src/common/middleware` | 0 % (0/73) | 0 % (0/44) |
| `src/common/filters` | 0 % (0/59) | 0 % (0/60) |
| `src/modules/users` | 72,6 % (138/190) | 55,7 % (44/79) |
| `src/modules/establishments` | 88,2 % (335/380) | 90,1 % (155/172) |
| `src/config` | 61,7 % (58/94) | 63,8 % (60/94) |
| `src/modules/customers` | 35,2 % (19/54) | 100 % (10/10) |
| `src/modules/dashboard` | 77,7 % (87/112) | 66,0 % (33/50) |
| **Total** | **61,2 % (2.254/3.681)** | **55,9 % (1.060/1.896)** |

## Condiciones de la gate

Siete condiciones, todas sobre **código nuevo**. En un análisis de PR Sonar
solo evalúa las condiciones de código nuevo, así que la política completa
aplica sin tocar el histórico.

| # | Métrica | Operador | Umbral | Por qué | Medido PR #45 | Medido PR #18 |
|---|---|---|---:|---|---:|---:|
| 1 | `new_coverage` | LT | 80 | Default de Sonar y recomendación pública para código nuevo: 80 % es el punto de partida para que lo nuevo esté suficientemente cubierto. | 92,9 % | 92,0 % |
| 2 | `new_branch_coverage` | LT | 70 | Sonar no trae umbral de ramas. El repo está en 55,9 % global; 70 exige probar decisiones en lo nuevo sin pedir un salto imposible. | 82,9 % | 82,1 % |
| 3 | `new_duplicated_lines_density` | GT | 3 | Default de Sonar. | 1,38 % | 0 % |
| 4 | `new_security_hotspots_reviewed` | LT | 100 | Default; obliga a revisar cada hotspot nuevo. | 100 % | 100 % |
| 5 | `new_security_rating` | GT | 1 | Rating A (sin vulnerabilidades nuevas). | A | A |
| 6 | `new_reliability_rating` | GT | 1 | Rating A (sin bugs nuevos). | A | A |
| 7 | `new_maintainability_rating` | GT | 1 | Rating A (sin code smells nuevos). | A | A |

### Sobre el 80 % de `new_coverage`

No es un número elegido por el equipo: es la condición del gate integrado
`Sonar way` y la recomendación de Sonar para Clean as You Code. En sus propias
palabras, 80 % es «un buen punto de partida para asegurar que el código nuevo
está suficientemente cubierto»; personalizarlo a 100 % se desaconseja como
default porque encarece cambios pequeños y empuja a tests de relleno.

### Sobre `new_branch_coverage`

`branch_coverage` mide, en cada línea con expresiones booleanas, si cada
condición se evaluó alguna vez a `true` y a `false`:
`(CT + CF) / (2 × B)`. `new_branch_coverage` aplica la misma definición solo al
código nuevo. Es una condición válida de quality gate en SonarCloud y se apoya
en los datos de ramas que ya trae el `lcov` de Jest.

### Por qué no hay condición global de `coverage`

La cobertura global es 61,2 %. Una condición sobre `coverage` solo se evalúa en
el análisis de la rama principal, no en los PRs, así que no protege el flujo
diario. Además, la última análisis de la rama principal en Sonar no tiene
medidas de cobertura (fue un análisis sin `lcov`), por lo que un umbral global
hoy ni siquiera tendría dato. Se deja **sin condición bloqueante** y se vigila
con los objetivos blandos de abajo.

### Objetivos blandos por módulo (no bloqueantes)

Sonar no permite condiciones por módulo: se documentan como hoja de ruta y se
revisan a mano en los PRs que tocan cada dominio.

| Módulo | Objetivo | Hoy | Brecha |
|---|---:|---:|---|
| `auth` | 90 % | 28,6 % | 61,4 pp |
| `common/authz` | 90 % | 81,0 % | 9,0 pp |
| `bookings` | 90 % | 78,3 % | 11,7 pp |
| `establishments` | 80 % | 88,2 % | cumplido |
| `users` | 75 % | 72,6 % | 2,4 pp |
| `spaces` | 75 % | 52,9 % | 22,1 pp |
| `customers` | 75 % | 35,2 % | 39,8 pp |
| `dashboard` | 75 % | 77,7 % | cumplido |
| `config` | 75 % | 61,7 % | 13,3 pp |

`auth` a 90 % es hoy el objetivo más caro: 563 líneas sin cubrir de 789.

## Mutation testing (Stryker)

La cobertura dice qué líneas se ejecutan; la mutación dice si los tests las
comprueban de verdad. Se midió con StrykerJS 10.1.1 (`@stryker-mutator/core` y
`@stryker-mutator/jest-runner`, versiones exactas), runner de Jest,
`coverageAnalysis: perTest`, `concurrency: 1` y `jest.config.maxWorkers: 1` para
no agotar la RAM del equipo (con `concurrency: 2` y Jest sin límite se abren
decenas de workers de ts-jest y systemd-oomd mata el scope), más `--incremental`
para poder retomar.

La medición corre dentro de un cgroup con tope, de modo que un pico de memoria
mate el scope de Stryker y no la sesión del agente:

```bash
systemd-run --user --scope -p MemoryMax=3500M -p MemorySwapMax=1500M -- \
  npx stryker run --incremental                                   # authz
systemd-run --user --scope -p MemoryMax=3500M -p MemorySwapMax=1500M -- \
  npx stryker run stryker.bookings.conf.json --incremental        # bookings
```

Resultados medidos el 2026-12-01 sobre `develop` (`7cc4f47`), informes en
`reports/mutation/*.json` (ignorados por git). Los dos servicios principales
salen de `stryker.bookings.conf.json` (844 mutantes, 4 min 04 s); los otros 20
archivos del módulo, de una sola corrida con `stryker.baseline.json` (609
mutantes, 3 min 17 s); el guard de autorización, de `stryker.conf.json` (1 min
36 s). «Score total» cuenta los mutantes sin cobertura como no matados; «score
cubierto» los excluye. Un timeout cuenta como detectado, que es el criterio de
Stryker (aquí hay uno solo).

### Línea base de `modules/bookings` (22 archivos)

| Archivo | Mutantes | Matados | Sobreviven | Sin cobertura | Score total | Score cubierto |
|---|---:|---:|---:|---:|---:|---:|
| `bookings/bookings.service.ts` | 671 | 525 | 121 | 24 | 78,4 % | 81,3 % |
| `bookings/booking-notices.service.ts` | 173 | 163 | 9 | 1 | 94,2 % | 94,8 % |
| `bookings/day-close.service.ts` | 234 | 138 | 93 | 3 | 59,0 % | 59,7 % |
| `bookings/booking-notifications.service.ts` | 45 | 43 | 1 | 1 | 95,6 % | 97,7 % |
| `bookings/bookings-expiry.service.ts` | 32 | 23 | 0 | 9 | 71,9 % | 100,0 % |
| `bookings/booking-errors.ts` | 100 | 72 | 28 | 0 | 72,0 % | 72,0 % |
| `bookings/booking-idempotency.ts` | 36 | 22 | 12 | 2 | 61,1 % | 64,7 % |
| `bookings/booking-state.ts` | 54 | 47 | 7 | 0 | 87,0 % | 87,0 % |
| `bookings/booking-slot.ts` | 44 | 43 | 1 | 0 | 97,7 % | 97,7 % |
| `bookings/booking.constants.ts` | 14 | 11 | 3 | 0 | 78,6 % | 78,6 % |
| `bookings/bookings.controller.ts` | 20 | 3 | 0 | 17 | 15,0 % | 100,0 % |
| `bookings/booking-notices.controller.ts` | 1 | 1 | 0 | 0 | 100,0 % | 100,0 % |
| `bookings/day-close.controller.ts` | 5 | 0 | 0 | 5 | 0,0 % | 0,0 % |
| `bookings/dto/agenda-query.dto.ts` | 8 | 0 | 8 | 0 | 0,0 % | 0,0 % |
| `bookings/dto/day-close.dto.ts` | 8 | 0 | 0 | 8 | 0,0 % | 0,0 % |
| `bookings/dto/list-bookings-query.dto.ts` | 8 | 0 | 8 | 0 | 0,0 % | 0,0 % |
| `bookings/dto/create-booking.dto.ts` | 0 | — | — | — | n/a | n/a |
| `bookings/dto/create-tenant-booking.dto.ts` | 0 | — | — | — | n/a | n/a |
| `bookings/dto/list-booking-notices-query.dto.ts` | 0 | — | — | — | n/a | n/a |
| `bookings/dto/transfer-instructions-response.dto.ts` | 0 | — | — | — | n/a | n/a |
| `bookings/dto/update-booking-status.dto.ts` | 0 | — | — | — | n/a | n/a |
| `bookings/bookings.module.ts` | 0 | — | — | — | n/a | n/a |
| **Módulo `bookings` (22 archivos)** | **1.453** | **1.091** | **291** | **70** | **75,2 %** | **79,0 %** |

Los seis archivos con 0 mutantes (`bookings.module.ts` y cinco DTOs) solo
declaran decoradores y tipos; Stryker no genera mutantes ahí, así que su número
es 0 y no suman al total. En `agenda-query`, `day-close` y `list-bookings-query`
los 8 mutantes son las variantes de la regex `DATE_ONLY_PATTERN`, evaluada al
importar el módulo: sin un spec que la afirme sobreviven, o quedan sin cobertura
cuando ningún spec importa el archivo (`day-close`).

Lectura:

- `bookings.service.ts` (78,4 %) y `booking-notices.service.ts` (94,2 %) vienen
  del endurecimiento de aserciones; el resto del módulo baja el agregado a
  75,2 %.
- `day-close.service.ts` es la brecha grande: 234 mutantes y 59,0 %. Sobreviven
  la foto diaria (estados incluidos, `no_show`, orden de `spaceTotals`) y la
  reapertura. El e2e los recorre, pero Stryker no ejecuta e2e.
- `bookings-expiry.service.ts` mata todo lo que un test ejecuta (100 % de lo
  cubierto), pero 9 mutantes del temporizador no los ejecuta ningún test.
- Los controladores viven del e2e: `bookings.controller.ts` deja 17 mutantes sin
  cobertura unitaria y `day-close.controller.ts` los 5. Un spec de controlador
  los cubriría sin tocar producción.
- Los tres DTOs con mutantes no tienen spec: 24 mutantes de la misma regex de
  fecha que ningún test afirma. Es la brecha más barata de cerrar
  (`plainToInstance` + `validate` sobre una fecha inválida), como ya se hizo en
  otros módulos.
- El módulo queda entre el umbral bajo (60) y el alto (80): por encima del bajo
  gracias a los servicios y la lógica pura, lejos del alto por `day-close` y los
  controladores.

Fuera del módulo, el guard de autorización queda en **95,6 %** (183 mutantes,
175 matados, 8 supervivientes, 0 sin cobertura): `authz` ya soporta un umbral
alto y no es lo que bloquea la conversación sobre `bookings`.

### Alcance

Los 22 archivos de `src/modules/bookings` tienen número. Queda:

- el ratchet por archivo en CI: hoy la tabla se revisa a mano;
- decidir si el e2e entra en la medición (Stryker corre solo specs unitarios,
  por eso controladores y DTOs aparecen tan bajos);
- acordar el umbral por módulo antes de plantear `break`.

Para repetir la medición completa:

```bash
systemd-run --user --scope -p MemoryMax=3500M -p MemorySwapMax=1500M -- \
  npx stryker run stryker.bookings.conf.json --incremental   # 2 servicios
systemd-run --user --scope -p MemoryMax=3500M -p MemorySwapMax=1500M -- \
  npx stryker run stryker.baseline.json --incremental        # 20 archivos
```

`stryker.baseline.json` lista los 20 archivos restantes y comparte el runner de
Jest con `stryker.bookings.conf.json`; la lista se mantiene a mano si el módulo
gana archivos.

## Plan y límite

El workflow `.github/workflows/sonarcloud.yml` declara el plan **Free** en su
cabecera, y `docs/sonarcloud-setup.md` lo repite. La documentación de Sonar
limita las **custom quality gates** a los planes **Team y Enterprise**; al bajar
de plan, la organización vuelve a `Sonar way` y las gates propias dejan de
poder usarse.

La API de SonarCloud permite **crear** la gate y sus condiciones, pero rechaza
**asignarla** al proyecto en este plan. Evidencia medida el 2026-12-01:

```text
POST /api/qualitygates/copy       -> 200 {"id":168008,"name":"Reservas way"}
POST /api/qualitygates/create_condition (new_branch_coverage LT 70) -> 200
GET  /api/qualitygates/show?id=168008 -> 7 condiciones
POST /api/qualitygates/select     -> 403
  {"errors":[{"msg":"Organization 'ba0794ea-…' is not allowed to modify Quality gates"}]}
POST /api/qualitygates/set_as_default -> 403 (mismo error)
GET  /api/qualitygates/get_by_project -> {"id":9,"name":"Sonar way","default":true}
```

Conclusión: `Reservas way` queda **definida** (id `168008`, 7 condiciones) pero
**no asignada**; el proyecto sigue evaluando `Sonar way` (6 condiciones, sin
ramas). No es un problema del token ni de permisos del usuario: el mensaje
señala a la organización y coincide con el límite de plan documentado.

### Alternativa ejecutable mientras siga en Free

La única condición que `Sonar way` no cubre es `new_branch_coverage`. El
workflow `sonarcloud.yml` añade un paso que evalúa la política completa contra
las medidas del PR por API:

```bash
SONAR_TOKEN=... npx ts-node scripts/sonar-quality-gate.ts --audit-pr <número>
```

El paso corre después del scan (que ya espera `sonar.qualitygate.wait=true`), de
modo que las medidas están listas. Así se aplican hoy las siete condiciones,
incluida la de ramas, sin depender del plan. Si el día de mañana la organización
pasa a Team, `--apply` asigna `Reservas way` y el paso de auditoría sigue
funcionando como defensa en profundidad.

## Cómo aplicar y verificar

```bash
# 1) Ver la política sin tocar la red
npx ts-node scripts/sonar-quality-gate.ts --plan

# 2) Aplicar (requiere token con «Administer Quality Gates»)
SONAR_TOKEN=... npx ts-node scripts/sonar-quality-gate.ts

# 3) Verificar que el proyecto la tiene asignada y que las condiciones cuadran
SONAR_TOKEN=... npx ts-node scripts/sonar-quality-gate.ts --check

# 4) Evaluar un PR con las medidas reales de Sonar
SONAR_TOKEN=... npx ts-node scripts/sonar-quality-gate.ts --audit-pr 45
```

El script es idempotente: copia `Sonar way` la primera vez, luego crea,
actualiza o borra solo las condiciones que difieren, y al final lee
`api/qualitygates/get_by_project` y `api/qualitygates/show` para confirmar.
En el plan actual el paso 2 termina con el `403` explicado y deja la gate
definida; el paso 3 falla a propósito porque el proyecto sigue en `Sonar way`.
Variables: `SONAR_ORGANIZATION`, `SONAR_PROJECT_KEY`, `SONAR_GATE_NAME`,
`SONAR_HOST_URL`.

El token se genera en SonarCloud → *My Account* → *Security*. Un token de
análisis de proyecto no sirve: hace falta el permiso de administrar gates.

## Cómo se evalúa en cada PR

1. El workflow `SonarCloud` corre unitarios con cobertura y sube el análisis
   con `-Dsonar.qualitygate.wait=true`.
2. Sonar compara el PR con `develop` y evalúa las condiciones de código nuevo
   de `Sonar way` (cobertura de líneas, duplicación, hotspots y ratings).
3. El paso **Política de calidad (Reservas way)** ejecuta `--audit-pr` y añade
   la condición de ramas y el resto de la política. Si algo falla, el job queda
   rojo y el PR no se mergea.
4. El check requerido en `develop` es **SonarCloud / SonarCloud**.

## Nota sobre el dato de partida del PR #18

El `70,3 %` (50 de 179 líneas sin cubrir) que motivó esta tarea corresponde a un
análisis intermedio del PR #18. La medición **actual** de Sonar para ese PR es
**92,0 %** de cobertura (6/179 sin cubrir) y **82,1 %** de ramas. La política se
fundamenta en las medidas actuales, no en el valor histórico.

## Estado

- [x] Política definida y medida (7 condiciones, base y PRs #18/#45).
- [x] Script idempotente de definición, asignación y auditoría por PR.
- [x] Gate `Reservas way` creada con sus 7 condiciones (id `168008`).
- [ ] Gate asignada al proyecto: bloqueada por el plan (403); `Sonar way`
      sigue siendo la gate efectiva.
- [ ] Paso de auditoría en CI: entra con este PR; se activa en los PRs
      posteriores al merge.
- [x] Línea base de mutación completa (Stryker 10.1.1): los 22 archivos de
      `modules/bookings` en 75,2 % total / 79,0 % cubierto y el guard de
      autorización en 95,6 %; sin check bloqueante.
- [ ] Ratchet por archivo en CI y umbral por módulo antes de plantear Stryker
      como check bloqueante.
- [ ] Workflow nightly en matriz por archivo (B1): existe y se dispara a mano;
      la primera corrida completa (B2) y el `schedule` (N2) esperan a que el
      workflow esté en la rama por defecto.

## Cobertura de mutantes en código nuevo (modo reporte)

La cobertura de líneas dice qué se ejecutó; la de mutantes dice si un test
fallaría cuando la condición cambia. El workflow `Mutación (código nuevo)` corre
solo sobre los archivos de `src/` que toca el PR y cuenta los mutantes cuya
línea cae dentro de un rango **añadido** por el diff, así que no exige limpiar
el histórico.

El workflow es **opt-in**: se dispara al añadir la label `mutation` a un PR y
también por `workflow_dispatch`, así que un PR normal no paga la medición. Un
push no lo relanza y otra label deja el job en `skipped` (el filtro está en el
`if` del job, no en el evento). Tras un push hay que quitar y volver a poner la
label: no escucha `synchronize` a propósito. El check es report-only y no es
required en el ruleset de `develop`.

- **Umbral de referencia:** 60 % *cubierto* (eliminados / eliminados +
  supervivientes + timeout) sobre las líneas nuevas. Es el mismo punto de
  partida que la política de mutación del módulo de reservas.
- **Modo:** reporte. El job publica la tabla en el step summary, deja
  `reports/mutation/new-code.json` como artefacto y **no bloquea** el PR.
- **Para bloquear:** poner `MUTATION_GATE_ENFORCE: 'true'` en el workflow.
  Antes de hacerlo, dos sprints sin excepciones: un gate rojo el primer día se
  desactiva solo.
- **Línea base por archivo:** la tabla de referencia del histórico vive en este
  documento (ver «Línea base de `modules/bookings`»); ningún archivo puede bajar de su
  nivel, y esa comprobación se hace en revisión hasta que exista el ratchet en
  CI.
- **Mutantes estáticos:** el config que genera el script lleva `ignoreStatic`.
  Son mutaciones de ámbito de módulo (constantes, regex, decoradores) que no se
  pueden atribuir a un test: cada una re-ejecuta la suite entera, y en un PR
  grande estiman ~90 % del tiempo (en el PR #56, 204 de 1.619 mutantes, 92 %).
  El informe dice cuántos se ignoraron; la línea base del módulo sí los mide.
  Sin `ignoreStatic` ese PR no terminaba dentro del `timeout-minutes: 30`.

```bash
# local, sobre el diff de la rama actual contra develop
npm run quality:mutation-new

# acotado a un archivo, útil para una corrida manual
npx ts-node scripts/mutation-new-code.ts --files src/modules/bookings/bookings.service.ts

# exigir el umbral en local
npx ts-node scripts/mutation-new-code.ts --enforce --threshold 60
```

El tope por defecto es de 10 archivos (`--max-files`); si un PR toca más, el
informe lo dice y omite el resto, para que la corrida no crezca sin límite.
Stryker corre con `concurrency: 1` y `maxWorkers: 1` a propósito: en la máquina
de desarrollo 16 GB no alcanzan para más y en el runner comparte CPU con el
resto del job.

## Medición nightly en matriz (B1)

`stryker.nightly.conf.json` es la lista única de archivos a medir y
`.github/workflows/mutation-nightly.yml` lanza un job por archivo: la matriz se
deriva de su `mutate`, así que un archivo nuevo se añade en un solo sitio. Cada
job tiene `timeout-minutes: 90`, guarda `nightly.json` y
`nightly-summary.json` como artefacto, publica una tabla en el step summary y
cachea `*.incremental.json` para los reruns. Sigue en report-only, con
`thresholds.break: null`.

La lista excluye `bookings/day-close.controller.ts`, `bookings/dto/day-close.dto.ts`
y `auth/services/auth.service.ts`: no tienen spec unitario, `enableFindRelatedTests`
no encuentra tests y Stryker aborta con `No tests were found`. Su cobertura es
e2e; incluirlos exige escribir un spec, no relajar el workflow.

```bash
# corrida completa (todos los archivos de `mutate`), con el cgroup acotado
systemd-run --user --scope -p MemoryMax=3500M -p MemorySwapMax=1500M -- \
  npx stryker run stryker.nightly.conf.json --incremental

# un solo archivo, igual que un job de la matriz
npx ts-node scripts/mutation-nightly.ts --file src/modules/bookings/booking-slot.ts
```

`scripts/mutation-nightly.ts` imprime un JSON con tiempo real, mutantes, score
total/cubierto y minutos por mutante: es el formato de la tabla de línea base
que produce B2. El workflow se dispara por `workflow_dispatch` y por la label
`mutation-nightly` en un PR. La label es el arranque en frío: `workflow_dispatch`
exige que el workflow esté registrado, y aquí la rama por defecto (`main`) va
por detrás de `develop`; una vez registrado, el dispatch funciona desde
cualquier rama.
