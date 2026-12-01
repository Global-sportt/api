# SonarQube Cloud (gratis) en GitHub Actions

SonarQube Cloud tiene **plan Free** para equipos pequeños; en la práctica aplica sobre todo a **repositorios públicos** en GitHub. Si el repo es privado, revisa límites y precios en [sonarcloud.io](https://sonarcloud.io).

## 1. Alta en SonarCloud

1. Entra en [https://sonarcloud.io](https://sonarcloud.io) con tu cuenta de GitHub.
2. Importa la organización **Global-sportt** (plan **Free**).
3. Crea el proyecto para el repo **api** (`+` → Analyze new project).
4. Método de análisis: **GitHub Actions** (no Automatic Analysis si ya tienes CI propio).
5. Anota **Organization Key** y **Project Key** en *Administration → Project Information*; deben coincidir **literalmente** con `sonar-project.properties` (`sonar.organization`, `sonar.projectKey`). Si el análisis creó claves en minúsculas (`global-sportt_api`), cámbialas en el archivo, no en Sonar.

## 2. Token en GitHub

1. En SonarCloud: **My Account → Security → Generate Tokens** (nombre p. ej. `github-actions-api`).
2. En GitHub: repo **api → Settings → Secrets and variables → Actions**.
   - Secreto: `SONAR_TOKEN` = el token de SonarCloud.
3. Variable de repositorio (para activar el workflow sin romper CI antes de tener token):
   - **Variables → New repository variable**
   - Nombre: `SONAR_ENABLED`
   - Valor: `true`

Mientras `SONAR_ENABLED` no sea `true`, el workflow **SonarCloud** se omite y no falla.

## 3. Qué hace el CI

Workflow `.github/workflows/sonarcloud.yml`:

- `fetch-depth: 0` (blame / new code).
- `npm test` con cobertura **lcov** (`coverage/lcov.info`).
- `SonarSource/sonarqube-scan-action@59db25f…` con `sonar-project.properties`, esperando el Quality Gate en PR y en `main` (`-Dsonar.qualitygate.wait`). En push a `develop` el análisis se sube igual, pero no se espera la gate: el plan Free no permite leerla fuera de la rama principal (`Organization is not allowed to access data from non main branches`) y hacerlo dejaba el run rojo siempre.
- `actions/checkout` y `actions/setup-node` fijadas por SHA (sin ignores de S7631).

No sustituye el job **Calidad** (`ci.yml`); corre en paralelo en PR/push a `develop`/`main`.

## 4. Quality Gate en PR (obligatorio en `develop`)

El ruleset **develop-protection** exige los checks **Calidad** y **SonarCloud**. Como el scan espera el gate, un gate rojo pone el job en rojo y bloquea el merge.

- No hace falta marcar `SonarCloud Code Analysis` (check de la app): el job del workflow ya refleja el gate.
- `SONAR_ENABLED=false` sigue siendo el interruptor de emergencia: el job se omite y GitHub trata un check omitido como no bloqueante. Solo un admin del repo puede cambiarlo.

## 5. Cliente (front)

Este repo no incluye aún workflow Sonar. Mismo patrón: `sonar-project.properties` con `sonar.sources=src`, workflow y proyecto `Global-sportt_cliente` en SonarCloud.

## 6. Error: CI analysis while Automatic Analysis is enabled

Si el job **SonarCloud** falla con exit code **3** y en el log aparece:

```text
ERROR You are running CI analysis while Automatic Analysis is enabled.
Please consider disabling one or the other.
```

El proyecto en SonarCloud tiene **Automatic Analysis** activo y al mismo tiempo el repo envía análisis vía **GitHub Actions** (`sonarqube-scan-action`). SonarCloud no permite los dos modos a la vez.

**Corrección (recomendada):** mantener el workflow y desactivar el análisis automático.

1. En [sonarcloud.io](https://sonarcloud.io), abre el proyecto **Global-sportt_api** (misma `projectKey` que en `sonar-project.properties`).
2. Menú **Project Settings** (engranaje) → **Administration** → **Analysis Method**.
3. Desactiva **Automatic Analysis** y deja el método basado en **CI** (GitHub Actions).
4. Guarda y **re-ejecuta** el workflow SonarCloud en el PR (o haz un push vacío).

**Permisos:** la opción solo la ve un **administrador del proyecto** en SonarCloud. Ser admin de la organización no basta si no tienes permisos sobre ese proyecto; pide a quien creó el proyecto o añádete como *Project Administrator*.

**Alternativa (no usar aquí):** quitar el step de Sonar del workflow y dejar solo Automatic Analysis — perderías cobertura de Jest (`lcov`) y el quality gate ligado a CI.

## 7. Dos checks distintos en el PR de GitHub

En el PR suelen aparecer **tres** líneas relacionadas con calidad; no son el mismo fallo:

| Check en GitHub | Qué es |
|-----------------|--------|
| **CI / Calidad** | Workflow `ci.yml` (tests, Cerbos, e2e, etc.). |
| **SonarCloud / SonarCloud** | Job del workflow `sonarcloud.yml`. En PR y en `main` espera el Quality Gate (`sonar.qualitygate.wait`): si el gate falla, el job también. En push a `develop` el job sube el análisis y no espera la gate (el plan Free no deja leerla fuera de la rama principal). |
| **SonarCloud Code Analysis** | Check de la **app** de Sonar en GitHub (decoración del PR). Refleja si el **Quality Gate** pasó o no en el último análisis del PR. |

Si desactivaste Automatic Analysis y **SonarCloud / SonarCloud** ya está verde pero **SonarCloud Code Analysis** sigue en rojo con *Quality Gate failed*, **no es** el conflicto CI vs automático: es que alguna condición del gate sigue incumplida (duplicación en código nuevo, cobertura, issues, etc.). Abre el check o el enlace a Sonar en el PR y mira la tarjeta *Quality Gate*.

**Comprobar que el automático quedó apagado:**

1. Proyecto en SonarCloud → **Project Information** → *Last analysis method* debe indicar análisis **CI**, no *Analyzed by SonarQube Cloud*.
2. **Administration → Analysis Method**: Automatic Analysis **OFF**.
3. En la org **global-sportt**, pestaña **Projects**: no debe haber **dos** proyectos del mismo repo `api` (p. ej. claves distintas); el `projectKey` del proyecto enlazado al repo debe coincidir con `sonar-project.properties` (`Global-sportt_api`).

Tras cambiar Analysis Method, haz un **commit vacío o re-run** del workflow en el **último** SHA del PR para no quedar con un check colgado de un análisis antiguo.

**Quality gate en el job:** configurado en `sonarcloud.yml` con `-Dsonar.qualitygate.wait` condicionado a PR y `main`. En push a `develop` no se espera porque el plan Free responde `Organization is not allowed to access data from non main branches` y el job quedaba rojo siempre; ese rojo no medía nada del código.

**Ruleset:** el check requerido en `develop` es **SonarCloud / SonarCloud** (ruleset `develop-protection`). No se exige el check de la app para no depender de su latencia; el workflow ya refleja el gate.

## 8. *0.0% Coverage on New Code* con Jest en CI

Sonar **no ejecuta** los tests: solo importa `coverage/lcov.info` generado **antes** del scanner (`sonar.javascript.lcov.reportPaths` en `sonar-project.properties`).

El quality gate *Coverage on New Code ≥ 80%* mide **líneas nuevas en `src/`** cubiertas por esos tests unitarios (los e2e no alimentan el LCOV del workflow Sonar).

Si el PR introduce código sin specs (p. ej. un controlador nuevo), Sonar puede marcar **0%** aunque el workflow esté verde. Añade specs de delegación (ver `bookings.controller.spec.ts`, `users.controller.spec.ts`) o excluye patrones en `sonar.coverage.exclusions` si es política del equipo.

En el dashboard del proyecto, si **cobertura global** también es 0%, el LCOV no se está enlazando (revisa el step *Comprobar informe LCOV* en `sonarcloud.yml` y que las rutas `SF:` empiecen por `src/`).