# Cola de fusión de la API

La PR y la cola de `develop` tienen commits distintos. GitHub pide `Calidad` y
`SonarCloud` para el commit temporal de la cola mediante el evento
[`merge_group`](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue).
El [token integrado de Actions](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow)
puede encolar la PR sin que arranquen esas ejecuciones. Aquí se usa solo para
consultar las PR y los controles.

## Activación en Global-sportt/api

1. Instalar una GitHub App limitada al repositorio `api`, con lectura y escritura
   en **Contents** y **Pull requests**. Mantener las reglas de aprobación y
   los controles de la cola. La aplicación no necesita omitir reglas.
2. En **Settings → Secrets and variables → Actions**, guardar la clave privada
   como secreto `AUTO_MERGE_APP_PRIVATE_KEY` y el identificador de cliente de la
   aplicación como variable `AUTO_MERGE_APP_CLIENT_ID`. El flujo genera un token
   temporal para este repositorio mediante
   [actions/create-github-app-token](https://github.com/actions/create-github-app-token).
3. Si ya existe un token de automatización independiente con esos permisos
   y acceso solo a `api`, se puede usar el secreto `AUTO_MERGE_TOKEN` dejando
   sin definir la variable de la aplicación. No copiar el token del cliente.
   Si se configura una aplicación y falla su autenticación, el paso falla.

El flujo solo intenta encolar PR abiertas, aprobadas y listas hacia `develop`.
Incluye el SHA revisado en la solicitud. GitHub sigue validando las reglas de la
rama. Si falta la identidad de escritura, el paso falla antes de encolar.
Mientras se configura, una persona con permisos puede encolar desde GitHub.

## Verificación

- Para ejecutar las pruebas locales con Bash y jq, usar
  `bash scripts/ci/test-merge-queue.sh`. Se simulan las consultas y el paso del tiempo.
- Al aprobar una PR, comprobar que la [cola](https://github.com/Global-sportt/api/queue/develop)
  muestra la identidad de la aplicación o del usuario de automatización.
- Verificar en [Actions](https://github.com/Global-sportt/api/actions?query=event%3Amerge_group)
  que CI y SonarCloud arrancan para el mismo commit temporal. El paso de
  encolado comprueba que aparezcan. La cola decide si sus resultados permiten
  fusionar.

## Si la cola se detiene

El primer grupo tiene cinco minutos desde que el flujo lo observa para publicar
su commit y, una vez observado ese commit, cinco minutos para registrar ambos
controles. Se identifica el SHA y qué controles faltan. Las entradas posteriores
pueden seguir esperando su turno. El flujo nunca extrae una PR automáticamente.

Si la entrada fue creada por `github-actions` y los controles no arrancaron,
corregir la identidad. Después, retirar y volver a encolar esa entrada desde
GitHub con un usuario autorizado. Si los controles ya arrancaron, revisar
sus registros. Una repetición sobre el SHA de la PR no satisface los controles
del commit de la cola.
