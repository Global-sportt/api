# ADR-007 — Presupuesto de tamaño y ratchet de arquitectura

- Estado: aceptado
- Fecha: 2026-12-03

## Contexto

`BookingsService` mide 1.448 líneas, `EstablishmentsService` 800,
`CardPaymentsService` 681 y `OAuthService` 543. Varias decenas de métodos
superan las 100 líneas. Cada feature nueva encuentra sitio dentro del servicio
existente, así que el diff crece, la revisión se vuelve más cara y la mutación
tiene menos probabilidad de matar mutantes en un archivo que ya nadie entiende
por completo.

Un límite global que se encienda de golpe obligaría a refactorizar todo el
repositorio antes de poder mergear nada. El mecanismo elegido es un **ratchet**:
se congela el tamaño actual de las clases y métodos que ya están por encima del
límite y, desde ahí, solo se permite bajar. El código nuevo nace por debajo del
límite desde el primer día.

## Decisión

### Métricas y límites

| Métrica | Clave en el baseline | Límite |
|---|---|---|
| Líneas de clase | `archivo#Clase` (`lines`) | 400 |
| Líneas por método | `archivo#Clase.metodo` (`lines`) | 80 |
| Ramas por clase | `archivo#Clase` (`branches`) | 40 |
| Métodos por clase | `archivo#Clase` (`methods`) | 15 |

Definiciones exactas, implementadas con la API del compilador de TypeScript en
`scripts/ci/check-architecture.ts`:

- **Líneas de clase**: desde la primera línea de la declaración (decoradores
  incluidos) hasta su llave de cierre. No cuenta el JSDoc anterior.
- **Líneas de método**: el mismo criterio para métodos, constructores, getters
  y setters. Las sobrecargas comparten clave y se mide la firma más grande.
- **Ramas**: cada `if` (un `else if` es un `if` anidado y suma otra), cada
  `case` (no `default`), cada ternario, cada `&&`, `||` y `??`, y cada `catch`.
  No cuentan `for`, `while`, `?.` ni las asignaciones (`&&=`, `||=`, `??=`).
- **Métodos por clase**: métodos, constructores, getters y setters declarados
  directamente en la clase; las sobrecargas cuentan una vez.
- **Alcance**: `src/**/*.ts`, excluyendo `*.spec.ts` y `*.d.ts`. Una clase
  anidada es una clave propia.

### Baseline

`architecture-baseline.json` contiene **solo las claves que hoy superan algún
límite**, con el valor actual de sus métricas. Es deuda aceptada, no una foto
de todo el repositorio. Para una clase se guardan las tres métricas; mientras
la entrada exista, ninguna de las tres puede subir en el baseline, aunque alguna
esté por debajo del límite global. Una excepción vigente amplía el techo
aplicable al comprobar el código actual, pero no autoriza a subir el valor
persistido. Para un método se guarda `lines`.

- `--check` (CI): una clave con baseline debe quedar en cada métrica por debajo
  o igual al valor registrado o al techo de una excepción vigente; una clave sin
  baseline debe cumplir el límite global desde el día uno. Una entrada obsoleta
  se avisa, no falla.
- `--update`: solo puede bajar valores. Retira las entradas que ya cumplen el
  límite o cuya clave desapareció. Falla si un valor subió o si una clave nueva
  nace por encima del límite: no puede añadir deuda nueva.
- `--init`: genera el baseline inicial y se niega a ejecutarse si el archivo ya
  existe. Es el único modo que puede registrar deuda existente.

El baseline inicial se creó una sola vez con
`npx ts-node scripts/ci/check-architecture.ts --init` sobre `origin/develop`
(a7c9fc9), antes de habilitar el paso de CI. Registra 8 clases y 22 métodos por
encima de algún límite.

### Extracción con `--move`

Una extracción no puede fallar por el método que se está extrayendo: el valor
del baseline debe viajar con el código. La receta es:

1. Crear el colaborador y mover allí el método. En la clase original se deja,
   si hace falta, un delegado pequeño; el método original no puede seguir por
   encima de 80 líneas.
2. Trasladar la entrada del baseline conservando su valor:

   ```bash
   npx ts-node scripts/ci/check-architecture.ts --move \
     'src/modules/bookings/bookings.service.ts#BookingsService.sendPaymentReminder -> src/modules/bookings/booking-payment-reminder.service.ts#BookingPaymentReminderService.sendPaymentReminder'
   ```

   Se admiten nombres cortos (`BookingsService.sendPaymentReminder ->
   BookingPaymentReminderService.sendPaymentReminder`) solo si son inequívocos.
   El destino no puede medir más líneas que el valor trasladado.
3. Ejecutar `--update` para bajar o retirar la entrada de la clase que se
   redujo.
4. Ejecutar `--check` antes de abrir el PR.

`--move` solo edita el baseline; no mueve código. Se usa únicamente en PRs de
extracción.

### Excepciones

No hay label de bypass. La única excepción posible es una entrada revisada en
el propio baseline:

```json
{
  "key": "src/modules/bookings/bookings.service.ts#BookingsService.sendPaymentReminder",
  "metric": "methodLines",
  "limit": 170,
  "reason": "Ventana de compatibilidad mientras se extrae el colaborador",
  "expires": "2026-12-20",
  "approvedBy": "@Dan1el71"
}
```

El verificador aplica `Math.max(baseline, excepción)`: una excepción puede
ampliar el techo aplicable, pero nunca reducirlo. En el ejemplo, si el baseline
del método es 154 y la excepción es 170, el techo efectivo es 170; una excepción
de 110 no daría margen porque `Math.max(154, 110)` sigue siendo 154.

El script valida el esquema completo (`key`, `metric`, `limit`, `reason`,
`expires`, `approvedBy`, sin campos extra). `expires` es una fecha
`YYYY-MM-DD`, no puede pasar de 30 días y una excepción caducada hace fallar
`--check` aunque el código cumpla. `limit` debe superar el límite global y solo
aplica a una clave que exista en el código. El archivo está cubierto por
`CODEOWNERS`, así que la excepción se aprueba en la revisión del PR.

## ESLint y CI

- `max-lines-per-function: ['warn', { max: 80 }]` en `eslint.config.mjs`, sin
  overrides por archivo. Es una señal temprana: cientos de funciones actuales
  superan las 80 líneas y convertirlo en error obligaría a un refactor masivo.
  El gate que bloquea es el ratchet.
- El paso **Presupuesto de arquitectura** corre después de Lint en
  `.github/workflows/ci.yml`. En PR compara la transición contra la revisión
  base antes de validar las fuentes:
  `npx ts-node scripts/ci/check-architecture.ts --check --base <baseline-base> --base-root <checkout-base>`.
  La referencia es el primer padre del commit de merge (`fetch-depth: 2`), no la
  punta actual de la rama base, para que el check no dependa de que `develop`
  avance durante el job. Rechaza cualquier aumento de un techo heredado, las
  entradas nuevas que no sean un traslado `--move` con el mismo valor, la
  reutilización de claves que ya no existían en la base y la retirada de una
  entrada que seguiría superando su techo congelado. Las reducciones y las
  excepciones temporales del ADR se conservan.
- Las claves distinguen el ámbito léxico: las clases locales llevan el nombre
  de la función o método que las contiene (`archivo#Funcion.Clase`), de modo que
  dos `class Local {}` en funciones distintas no colisionan. Las clases dentro
  de bloques de sentencia llevan `blockN` en el ámbito para separar bloques
  distintos con los mismos nombres; el ordinal se reinicia en cada función,
  método o bloque estático propietario, sigue el orden del AST y no cambia al
  insertar líneas en blanco ni bloques en otra función. Las clases expresadas
  (`const Service = class { ... }`) se miden igual que las declaraciones.
- Los métodos estáticos usan la clave `Clase.static:metodo`; los de instancia
  conservan `Clase.metodo`. Así `static run` y `run` no comparten techo ni
  cuentan como un solo miembro.

## Consecuencias

- Ningún PR sube el presupuesto por defecto: una clave existente no crece en el
  baseline y una nueva nace por debajo del límite. Una excepción temporal
  aprobada en `exceptions` puede ampliar el techo aplicable mientras esté
  vigente, justificada y con caducidad (por ejemplo, baseline 154 + excepción
  170 permite medir 170 sin cambiar el baseline a 170).
- Una feature nueva añade un colaborador; no suma líneas al servicio que ya
  está en el baseline.
- Una mejora se consolida ejecutando `--update`; si no se ejecuta, el baseline
  queda flojo, pero nunca puede subir, ni siquiera con una excepción temporal.
- El coste de revisión y la superficie de mutación dejan de crecer en los
  servicios grandes y bajan a medida que se extraen colaboradores.
