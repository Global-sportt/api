# ADR-002 — Provisión y backfill del catálogo de permisos

- Estado: aceptado
- Fecha: 2026-11-29
- Contexto: API de reservas, autorización con grupos y concesiones en PostgreSQL.

## Contexto

`PERMISSION_CATALOG` es la fuente de verdad de los permisos y los arrays
`OWNER_GRANT_CODES` / `STAFF_GRANT_CODES` la de lo que corresponde a cada grupo
de sistema. Hasta ahora:

- `prisma/seed.ts` hacía upsert de los permisos y de los grupos **globales**;
- `provisionEstablishmentGroups` solo se ejecutaba al **crear** una sede;
- no había ninguna migración que insertara códigos nuevos.

Consecuencia: al desplegar un código nuevo (`user:block`, `booking:confirm`, …)
las sedes existentes se quedaban sin la concesión y sus owner/staff no podían
usar la función. Peor: crear una sede antes de `prisma db seed` fallaba dentro
de la creación con `Falta el permiso …`, un error que no dice qué hacer.

## Decisión

1. Un único módulo, `authz-provisioning.ts`, reconcilia catálogo, grupos
   globales y grupos por sede. Es idempotente y se usa desde:
   - el seed (`prisma db seed`), y
   - la tarea de deploy `npm run authz:reconcile`.
2. El deploy ejecuta la tarea **antes** de arrancar la versión nueva.
3. La API valida al arrancar (`AuthzCatalogPreflight`) que `permissions`
   coincide con el catálogo. Si no coincide, no arranca y nombra las
   diferencias; no se espera al primer alta de sede.
4. La reconciliación de grants **añade, corrige el scope y elimina** lo que ya
   no está en el array del grupo. Antes solo hacía upsert y una concesión
   retirada del contrato se quedaba para siempre.
5. `npm run authz:check` es la versión de solo lectura para CI o para un
   preflight manual.

## Consecuencias

- Añadir un permiso deja de necesitar una migración: se añade al catálogo y al
  array del grupo, y el deploy lo propaga.
- Quitar un permiso del array **revoca** la concesión en la siguiente corrida.
  Es el comportamiento buscado, pero es destructivo: revisar el diff del array
  como se revisa una migración.
- El arranque depende de que la tarea se haya ejecutado. Un deploy que se salte
  el paso falla cerrado y con un mensaje accionable, en vez de servir 403.
- La tarea recorre todas las sedes; para volúmenes grandes se puede limitar con
  `establishmentIds` (lo usa el test de integración).

## Alternativas descartadas

- **Una migración SQL por permiso**: duplica el catálogo en SQL, no puede leer
  los arrays de TypeScript y vuelve a introducir la deriva que este ADR elimina.
- **Mantener el upsert solo en la creación de sede**: no cubre sedes existentes
  y sigue fallando en el momento menos útil.
