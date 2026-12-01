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
- `SonarSource/sonarqube-scan-action@v8` con `sonar-project.properties`.

No sustituye el job **Calidad** (`ci.yml`); corre en paralelo en PR/push a `develop`/`main`.

## 4. Quality Gate en PR (opcional)

Con la app de SonarCloud instalada en GitHub, los PR muestran resumen y decoración. Para **exigir** el análisis en merge:

- **Settings → Branches → Branch protection** → required check `SonarCloud`.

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