# Despliegue y reversión segura

Procedimiento para publicar una imagen y, sobre todo, para **volver a la imagen
anterior sin dejar la base y los permisos desincronizados**. Aplica a cualquier
release; los nombres concretos de migraciones y códigos son los de este bloque y
se sustituyen por los de la release que se esté revirtiendo.

Reglas que hacen la reversión delicada:

1. **Las migraciones son solo de ida.** Prisma no genera `down`: la imagen
   anterior no deshace el esquema y `prisma migrate deploy` con el código viejo
   no revierte nada.
2. **El reconcile de permisos es aditivo.** `npm run authz:reconcile` hace
   `upsert` del catálogo y ajusta las concesiones de los grupos, pero **no borra
   códigos** que ya no estén en su `PERMISSION_CATALOG`.
3. **La API se niega a arrancar con un catálogo que no coincide.**
   `AuthzCatalogPreflight` corre en `onApplicationBootstrap` y
   `assertCatalogMatches` informa cada diferencia, incluida `sobra en la base:
   <code>` para los códigos que la imagen anterior no conoce. Por eso **arrancar
   la imagen previa sola falla** después de reconciliar la base con la nueva.

## Antes de desplegar (obligatorio)

```bash
# 1. Snapshot lógico de la base y del tag de la imagen que queda en producción
pg_dump --format=custom "$DATABASE_URL" > pre-release.dump
docker image inspect <imagen-anterior> --format '{{.Id}}'

# 2. El código nuevo, contra la base tal como está hoy
npm run authz:check         # exit 1 = hay códigos por crear o campos distintos
# 3. Aplicar catálogo y concesiones, después migraciones, recién entonces arrancar
npm run authz:reconcile
npx prisma migrate deploy
npm run db:verify-constraints
```

Orden: `authz:reconcile` antes de `migrate deploy` y antes de arrancar la API.
El arranque valida el catálogo, no las migraciones.

## Reversión: dos rutas

### Ruta A — restaurar el snapshot (preferida)

Úsala cuando la release cambió datos, backfills, constraints o borró filas; es la
única que devuelve el esquema exacto que la imagen anterior espera.

```bash
# 1. Sacar la imagen nueva de rotación (balanceador/ASG) y esperar el drenaje
# 2. Restaurar la base completa
pg_restore --clean --if-exists --no-owner --dbname "$DATABASE_URL" pre-release.dump
# 3. Arrancar la imagen anterior con su propio entorno
# 4. Verificar (ver checklist)
```

Tras restaurar, la tabla `_prisma_migrations` es la del snapshot: no hace falta
tocar nada más.

### Ruta B — reversión quirúrgica sin snapshot

Solo si las migraciones nuevas son aditivas (columnas/tablas nuevas, sin
backfill destructivo) y no hay datos nuevos que perder. Pasos, en este orden:

```bash
# 0. Snapshot de emergencia antes de tocar nada
pg_dump --format=custom "$DATABASE_URL" > rollback-pre.dump

# 1. Parar la imagen nueva (nada escribe mientras se reconcilia hacia atrás)
```

**1. Códigos de permiso que la imagen anterior no conoce.** La lista exacta sale
del propio código anterior, que es el oráculo:

```bash
git checkout <tag-o-sha-anterior>
npm run authz:check || true   # imprime "sobra en la base: <code>" por cada uno
```

Con esa lista, borrar concesiones y códigos en una sola transacción (la FK
`security_group_permissions.permission_id` es `ON DELETE CASCADE`, pero el
`DELETE` explícito deja el conteo auditable):

```sql
BEGIN;
DELETE FROM security_group_permissions
 WHERE permission_id IN (
   SELECT id FROM permissions WHERE code IN ('user:block', 'shift:close', 'plan:manage')
 );
DELETE FROM permissions WHERE code IN ('user:block', 'shift:close', 'plan:manage');
COMMIT;
```

No borres códigos que la imagen anterior **sí** conoce: el preflight también
falla con `falta en la base: <code>`.

**2. Constraints que la release estrechó.** Cada migración deja su inverso en el
propio archivo. Ejemplo de este bloque
(`20261213211000_shifts_closed_interval_exclusion`): la exclusión volvía a mirar
todos los estados y la anterior solo los turnos abiertos.

```sql
ALTER TABLE "shifts" DROP CONSTRAINT "shifts_no_establishment_overlap";
ALTER TABLE "shifts"
  ADD CONSTRAINT "shifts_no_establishment_overlap"
  EXCLUDE USING gist (
    "establishment_id" WITH =,
    tstzrange("starts_at", "ends_at", '[)') WITH &&
  )
  WHERE ("status" = 'open');
```

Ejecuta el inverso **y** retira la fila de la migración, o el próximo
`migrate deploy` de la imagen nueva creerá que ya está aplicada:

```sql
DELETE FROM _prisma_migrations
 WHERE migration_name = '20261213211000_shifts_closed_interval_exclusion';
```

`npx prisma migrate resolve --rolled-back <migración>` sirve para una migración
**fallida**, no para una aplicada con éxito: no la uses aquí.

**3. Invalidar la caché de autorización** (la versión es una fila única y las
instancias la releen; sin esto una instancia puede servir permisos ya borrados
hasta el TTL):

```sql
UPDATE authorization_versions SET version = version + 1, updated_at = now() WHERE id = 1;
```

**4. Arrancar la imagen anterior y verificar** (checklist siguiente). El
`AuthzCatalogPreflight` es la garantía: si la base quedó con códigos de más, la
API no arranca y el log dice exactamente cuáles.

## Checklist de verificación post-reversión

```bash
npm run authz:check          # debe salir 0 con el código de la imagen EN PRODUCCIÓN
curl -fsS "$API/health/ready"            # base y PDP en verde
npm run db:verify-constraints            # constraints e índices del esquema vigente
```

Y una prueba funcional por rol: iniciar sesión, abrir una ruta con
`@RequiresCapability` (por ejemplo lanzar una convocatoria) y confirmar que un
permiso retirado responde 403 en lugar de 500.
