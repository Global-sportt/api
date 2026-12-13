# ADR-008 — Planes y capacidades del establecimiento

- Estado: aceptado
- Fecha: 2026-12-02

## Contexto

Las funciones de pago (eventos deportivos, noticias, convocatorias) no se
pueden decidir con el modelo de autorización actual. Un permiso responde *quién*
es el usuario y qué alcance tiene (`own`, `establishment`, `platform`), pero no
responde *qué tiene contratado* el establecimiento. Un Dueño con
`establishment:read` y `booking:manage` no debería crear competencias si su sede
está en la capa gratuita.

Resolverlo con `if (plan.name === 'premium')` en cada controlador tiene los
problemas conocidos: el nombre del plan se vuelve contrato, cada función nueva
exige un `if` nuevo y cambiar los beneficios no cambia el comportamiento.

## Decisión

### Modelo

```
plans                 (id TEXT PK, name UNIQUE)
capabilities          (code TEXT PK, name, description)
plan_benefits         (plan_id → plans, capability_code → capabilities,
                       label, UNIQUE(plan_id, capability_code))
establishments.plan_id → plans(id), DEFAULT 'free'
```

- `plans.id` es el slug estable (`free`, `basic`, `premium`) y es lo que guarda
  la sede. El `name` es texto visible y **no se compara en código**.
- `capabilities.code` es la clave que declara la ruta (`eventos.gestionar`,
  `noticias.crear`, `convocatorias.lanzar`). Es el identificador, no una fila
  con uuid: la clave es el contrato y no cambia.
- `plan_benefits.label` es el texto del beneficio que ve el usuario. La única
  `(plan_id, capability_code)` impide dos beneficios para la misma capacidad.
- Quitar un beneficio apaga la capacidad para quien tenga el plan, pero no
  borra reservas, competencias ni noticias ya creadas: no hay cascada sobre los
  datos de negocio.

La migración crea el catálogo y los tres planes iniciales. La capa gratuita no
incluye capacidades; básico y premium incluyen `eventos.gestionar`. Insertarlos
en la migración (y no solo en el seed) es necesario porque la FK
`establishments.plan_id` necesita la fila `free` en cualquier base migrada, y
producción no ejecuta seeds. `establishments.plan_id` nace con
`NOT NULL DEFAULT 'free'`, que backfillea las sedes existentes; verificado en
una base con una sede previa a la migración.

### Las dos comprobaciones

| Pregunta | Fuente | Capa |
| --- | --- | --- |
| ¿Quién es y qué alcance tiene? | `security_groups` + Cerbos | `AuthorizationGuard` |
| ¿Qué tiene contratado la sede? | `plans` + `plan_benefits` | `PlanCapabilityGuard` |

Una ruta de pago declara **las dos**: `@Authorize('eventos', 'create')` y
`@RequiresCapability('eventos.gestionar')`. El orden obligatorio es
`TenantGuard` → `AuthorizationGuard` → `PlanCapabilityGuard`: primero se valida
la sede y el permiso del grupo, después la capacidad. El guard responde
`403 CAPABILITY_DENIED` antes de que el controlador corra.

Las capacidades **no** van por Cerbos. Cerbos evalúa principal, recurso y
acción; el plan es un atributo del establecimiento que cambia por contrato, no
una política de usuario, y no debe entrar en el catálogo de permisos ni en los
grupos. Se resuelven con la misma *forma* que los permisos (resolver + caché en
memoria + versión global), no con la misma política.

### Resolver y caché

`CapabilityResolver.resolve(establishmentId)` devuelve:

```json
{
  "establishmentId": "…",
  "plan": { "id": "basic", "name": "Básico" },
  "capabilities": ["eventos.gestionar", "noticias.crear"]
}
```

Caché en memoria por instancia, TTL 60 s, con `authorization_versions.version`
en la clave, igual que `PermissionResolver`. La migración agrega triggers
`AFTER INSERT OR UPDATE OR DELETE` sobre `plans` y `plan_benefits`, y
`AFTER UPDATE OF plan_id` sobre `establishments`, que reutilizan
`bump_authz_version()`: cambiar un beneficio o mover una sede de plan invalida
la caché en la siguiente petición sin reiniciar el API. Un cambio de plan no
invalida decisiones de Cerbos porque el plan no participa en ellas.

`invalidate()` queda para tests y reinicios controlados.

### Sesión y clientes

El JWT sigue llevando solo `userId`/`sessionId`. Las capacidades no viajan en el
token por la misma razón que los permisos: un cambio de contrato no debe esperar
a que expire un access token.

La proyección es `GET /establishments/:establishmentId/capabilities`
(`@Authorize('establishment', 'read')`, `TenantGuard` delante) y devuelve el
plan activo, **las claves del grupo** y **la lista de capacidades**:

```json
{
  "establishmentId": "…",
  "plan": { "id": "basic", "name": "Básico" },
  "permissions": { "establishment:read": "establishment", "booking:create": "own" },
  "capabilities": ["eventos.gestionar", "noticias.crear"]
}
```

`permissions` y `capabilities` son listas distintas: el cliente las evalúa por
separado y no las suma. Sin sede en el contexto no hay plan, así que la
respuesta global sería `capabilities: []`; no se expone un endpoint global
porque no aporta nada.

El endpoint es una puerta de UX: la API sigue aplicando el guard en cada ruta.
Un cliente con caché vieja recibe `403 CAPABILITY_DENIED` y recarga el contexto.

### Endpoint del Maestro

`POST /admin/plans` (`plan:manage`, solo plataforma) recibe:

```json
{
  "name": "Plan competencias",
  "benefits": [
    { "capability": "eventos.gestionar", "label": "Crear competencias, inscripciones y tablas de posiciones" }
  ]
}
```

Reglas:

- Al menos un beneficio; sin beneficios responde 400 y no escribe.
- Dos beneficios con la misma capacidad responden 400.
- Una capacidad fuera del catálogo responde 400 (DTO y servicio).
- El identificador estable se deriva del nombre (`Básico` → `basico`); si el
  nombre o el identificador ya existen, responde 409. El endpoint no inventa
  precio ni duración porque este bloque no los modela.
- `GET /admin/plans` lista el catálogo con sus beneficios. El Maestro ve todos
  los planes; Dueño, Administrador y Cliente reciben 403.

`plan:manage` entra al catálogo de permisos como `platform` y no es sensible: no
expone datos de contacto ni llaves. El grupo `platform-admin` lo recibe por el
reconcile normal (`PLATFORM_ADMIN_GRANT_CODES = PERMISSION_CODES`).

### Rutas que deben declarar capacidad

| Módulo | Rutas | Capacidad |
| --- | --- | --- |
| Eventos deportivos | crear/editar competencias, inscripción paga, equipos, resultados, tabla | `eventos.gestionar` |
| Noticias | crear/editar noticias | `noticias.crear` |
| Convocatorias | lanzar convocatoria | `convocatorias.lanzar` |

Este bloque entrega el mecanismo genérico. Las rutas de noticias y
convocatorias lo declaran con `@RequiresCapability`, y el módulo de eventos —ya
integrado— comprueba la misma capacidad **por sede** con
`PlanEventCapabilityAdapter`, porque una competencia multisede exige la
capacidad en cada sede del cuerpo y no solo en la de la ruta.

**Pagos con tarjeta:** `src/modules/card-payments/**` está fuera de alcance en
este bloque. Si una ruta de cobro necesita una capacidad, se declara con
`@RequiresCapability(...)` y `PlanCapabilityGuard` en el `@UseGuards` de su
controlador; no se editó para no mezclar este contrato con el flujo de DaviPay.
Documentado como pendiente, no aplicado.

### Fail-closed y Maestro

- Una ruta con `@RequiresCapability` que no puede resolver la sede (sin path ni
  query `establishmentId`) responde `403 CAPABILITY_DENIED`; no se asume plan.
- El Maestro **no** tiene bypass cuando actúa sobre una sede: si la ruta declara
  la capacidad, la sede tiene que tenerla. Las funciones de plataforma
  (catálogo de planes, lectura consolidada) simplemente no declaran capacidad.
- El controlador nunca compara el nombre del plan ni el nombre del rol.

## Consecuencias

- Cambiar un beneficio con el endpoint o por SQL enciende/apaga la función en la
  siguiente petición; no hay despliegue ni `if` nuevo.
- El seed es aditivo: crea o actualiza capacidades, planes y beneficios, y no
  borra un beneficio que Negocio haya quitado. Reejecutarlo no revierte cambios
  de catálogo.
- No hay flujo de asignación de plan expuesto todavía: las sedes nacen en
  `free` y el cambio se hace por base de datos o por una tarea posterior. Es
  deliberado; este bloque no inventa precios, cobros ni fechas de corte.
- La lista de capacidades puede quedar momentáneamente vieja (TTL 60 s) en una
  instancia que no reciba el bump; el guard usa la misma versión global y la
  ventana máxima es de un minuto.
- Retirar una capacidad no borra datos; solo evita nuevas operaciones.

## Alternativas descartadas

- **Capacidades como permisos de Cerbos:** mezcla identidad con contrato y
  obliga a recrear políticas por cada plan; además Cerbos no conoce la tabla de
  planes.
- **Nombre del plan en el controlador:** convierte el texto visible en
  contrato y exige un cambio de código por cada ajuste comercial.
- **Capacidades en el JWT:** un cambio de plan exigiría esperar la expiración
  del token o revocar sesiones.
- **Versión de caché separada:** dos versiones que pueden desincronizarse. Se
  reutiliza `authorization_versions` porque la invalidación es barata y el
  evento (cambio de catálogo) es raro.
