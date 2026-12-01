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
systemd-run --user --scope -p MemoryMax=3G -p MemorySwapMax=1G -- \
  npx stryker run --incremental                                   # authz
systemd-run --user --scope -p MemoryMax=3G -p MemorySwapMax=1G -- \
  npx stryker run stryker.bookings.conf.json --incremental        # bookings
```

Resultados medidos el 2026-12-01 (informes en `reports/mutation/*.json`,
ignorados por git). «Score total» cuenta los mutantes sin cobertura como no
matados; «score cubierto» los excluye:

| Objetivo | Mutantes | Matados | Sobreviven | Sin cobertura | Score total | Score cubierto | Tiempo |
|---|---:|---:|---:|---:|---:|---:|---:|
| `common/authz/authorization.guard.ts` | 183 | 119 | 49 | 15 | 65,0 % | 70,8 % | 1 min 15 s |
| `bookings/bookings.service.ts` | 671 | 242 | 194 | 235 | 36,1 % | 55,5 % | — |
| `bookings/booking-notices.service.ts` | 173 | 76 | 90 | 7 | 43,9 % | 45,8 % | — |
| **bookings (2 archivos)** | **844** | **318** | **284** | **242** | **37,7 %** | **52,8 %** | **2 min 41 s** |

Lectura:

- `authz` supera el umbral bajo (60) pero queda lejos del alto (80): sobreviven
  49 mutantes, sobre todo en el parseo de atributos y en las ramas de decisión
  del guard.
- `bookings` queda por debajo del umbral bajo: sobreviven 284 mutantes y 242
  caen en código que ningún test ejecuta. Los tests actuales mockean Prisma y
  comprueban el flujo, no las condiciones.
- Por eso Stryker **no entra todavía como check bloqueante** en CI: primero hay
  que subir `bookings` y acordar un umbral por módulo. El `break` queda en
  `null` a propósito.

Alcance pendiente: de los 22 archivos (3.920 LOC) de `src/modules/bookings` solo
se midieron los dos servicios principales. Quedan sin medir `bookings-expiry`,
`day-close`, `booking-idempotency`, `booking-errors`, `booking-state`, los
controladores y los DTOs. Para retomar sin repetir trabajo:

```bash
npx stryker run stryker.bookings.conf.json --incremental
```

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
- [x] Spike de mutación medido (Stryker 10.1.1): `authz/authorization.guard.ts`
      65,0 % y dos servicios de `bookings` 37,7 %; sin check bloqueante.
- [ ] Mutación del resto de `modules/bookings` (20 archivos) y umbral por
      módulo antes de plantear Stryker en CI.

## Cobertura de mutantes en código nuevo (modo reporte)

La cobertura de líneas dice qué se ejecutó; la de mutantes dice si un test
fallaría cuando la condición cambia. El workflow `Mutación (código nuevo)` corre
solo sobre los archivos de `src/` que toca el PR y cuenta los mutantes cuya
línea cae dentro de un rango **añadido** por el diff, así que no exige limpiar
el histórico.

- **Umbral de referencia:** 60 % *cubierto* (eliminados / eliminados +
  supervivientes + timeout) sobre las líneas nuevas. Es el mismo punto de
  partida que la política de mutación del módulo de reservas.
- **Modo:** reporte. El job publica la tabla en el step summary, deja
  `reports/mutation/new-code.json` como artefacto y **no bloquea** el PR.
- **Para bloquear:** poner `MUTATION_GATE_ENFORCE: 'true'` en el workflow.
  Antes de hacerlo, dos sprints sin excepciones: un gate rojo el primer día se
  desactiva solo.
- **Línea base por archivo:** la tabla de referencia del histórico vive en este
  documento (ver «Línea base de reservas»); ningún archivo puede bajar de su
  nivel, y esa comprobación se hace en revisión hasta que exista el ratchet en
  CI.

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

## Línea base de mutación de reservas

Medición del **2026-12-01** sobre `develop` (`7cc4f47`), Stryker 10.1.1 con
`concurrency: 1` y `maxWorkers: 1`, `--incremental`, dentro de un cgroup de 3 GB.
Los configs viven en el repo: `stryker.bookings.conf.json` (reservas) y
`stryker.conf.json` (guard de autorización).

```bash
systemd-run --user --scope -p MemoryMax=3G -p MemorySwapMax=1G -- \
  npx stryker run stryker.bookings.conf.json --incremental
systemd-run --user --scope -p MemoryMax=3G -p MemorySwapMax=1G -- \
  npx stryker run stryker.conf.json --incremental
```

### Archivos grandes

| Archivo | Mutantes | Eliminados | Supervivientes | Sin cubrir | Cubierto | Total |
|---|---:|---:|---:|---:|---:|---:|
| `bookings.service.ts` | 671 | 525 | 121 | 24 | 81,3 % | 78,4 % |
| `booking-notices.service.ts` | 173 | 163 | 9 | 1 | 94,8 % | 94,2 % |
| `authorization.guard.ts` | 183 | 175 | 8 | 0 | 95,6 % | 95,6 % |

### Los 20 archivos restantes de `bookings`

| Archivo | Mutantes | Eliminados | Supervivientes | Sin cubrir | Cubierto | Total |
|---|---:|---:|---:|---:|---:|---:|
| `booking-errors.ts` | 100 | 72 | 28 | 0 | 72 % | 72 % |
| `booking-idempotency.ts` | 36 | 22 | 12 | 2 | 65 % | 61 % |
| `booking-notices.controller.ts` | 1 | 1 | 0 | 0 | 100 % | 100 % |
| `booking-notifications.service.ts` | 45 | 43 | 1 | 1 | 98 % | 96 % |
| `booking-slot.ts` | 44 | 43 | 1 | 0 | 98 % | 98 % |
| `booking-state.ts` | 54 | 47 | 7 | 0 | 87 % | 87 % |
| `booking.constants.ts` | 14 | 11 | 3 | 0 | 79 % | 79 % |
| `bookings-expiry.service.ts` | 32 | 23 | 0 | 9 | 100 % | 72 % |
| `bookings.controller.ts` | 20 | 3 | 0 | 17 | 100 % | 15 % |
| `bookings.module.ts` | 0 | 0 | 0 | 0 | — | — |
| `day-close.controller.ts` | 5 | 0 | 0 | 5 | — | 0 % |
| `day-close.service.ts` | 234 | 138 | 93 | 3 | 60 % | 59 % |
| `dto/agenda-query.dto.ts` | 8 | 0 | 8 | 0 | 0 % | 0 % |
| `dto/create-booking.dto.ts` | 0 | 0 | 0 | 0 | — | — |
| `dto/create-tenant-booking.dto.ts` | 0 | 0 | 0 | 0 | — | — |
| `dto/day-close.dto.ts` | 8 | 0 | 0 | 8 | — | 0 % |
| `dto/list-booking-notices-query.dto.ts` | 0 | 0 | 0 | 0 | — | — |
| `dto/list-bookings-query.dto.ts` | 8 | 0 | 8 | 0 | 0 % | 0 % |
| `dto/transfer-instructions-response.dto.ts` | 0 | 0 | 0 | 0 | — | — |
| `dto/update-booking-status.dto.ts` | 0 | 0 | 0 | 0 | — | — |
| **Total** | 609 | 403 | 161 | 45 | **71,5 %** | **66,2 %** |

### Lectura

- **`day-close.service.ts` es el hueco grande**: 234 mutantes y 59,7 % total.
  Es el archivo con más mutantes sin cubrir de todo el módulo (93) y el que
  más se beneficia del siguiente ciclo de tests.
- **Controladores sin cobertura de sus guards**: `bookings.controller.ts` tiene
  17 de 20 mutantes sin ejecutar y `day-close.controller.ts` los 5. Los tests
  actuales cubren el servicio, no la ruta.
- **DTOs con supervivientes**: los tres con `IsEnum`/`IsUUID`/`IsISO8601`
  (8 mutantes cada uno) quedan al 0 % porque class-validator no se ejecuta en
  los tests unitarios; son candidatos a un test de validación con
  `validate()`.
- **Fallo cerrado por archivo (ratchet)**: ningún archivo puede bajar de su
  nivel actual. La comprobación se hace en revisión con esta tabla y, cuando
  el check de código nuevo lleve dos sprints estable, se convierte en un paso
  de CI que compara el informe de mutación con estos números.
