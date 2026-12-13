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
4. **La base no se "arregla" a mano.** Permisos, concesiones, datos y la tabla
   `_prisma_migrations` deben volver juntos y desde el mismo respaldo. Borrar
   filas de `permissions`/`security_group_permissions` o editar
   `_prisma_migrations` en producción deja la base sin auditoría, con el
   ledger desincronizado del esquema real y con el preflight fallando en el
   sentido contrario (`falta en la base: <code>`). Si hace falta revertir, se
   restaura el respaldo coordinado.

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

## Reversión: restaurar el respaldo coordinado

La única reversión soportada es **restaurar el snapshot previo** de forma
coordinada. No se borran permisos ni datos a mano y no se edita
`_prisma_migrations` en producción: el respaldo trae esquema, catálogo,
concesiones, datos y ledger consistentes entre sí, que es exactamente lo que la
imagen anterior espera.

### Procedimiento

```bash
# 1. Acordar la ventana con el dueño de la release y sacar la imagen nueva de
#    rotación (balanceador/ASG); esperar el drenaje.
# 2. Detener toda escritura (API, workers y cron) y respaldar la base actual:
pg_dump --format=custom "$DATABASE_URL" > rollback-pre.dump

# 3. Restaurar el snapshot previo (esquema, permisos, datos y ledger juntos)
pg_restore --clean --if-exists --no-owner --dbname "$DATABASE_URL" pre-release.dump

# 4. Arrancar la imagen anterior con su propio entorno
# 5. Verificar (checklist siguiente)
```

Tras restaurar, `_prisma_migrations` es la del snapshot: no se toca. Si el
respaldo no está disponible o la restauración no es viable, se detiene el
despliegue y se escala al dueño de la release; **no** se sustituye por borrados
manuales de `permissions`/`security_group_permissions` ni por un `DELETE` en
`_prisma_migrations`.

### Por qué no se revierte "quirúrgicamente" en producción

- El reconcile de permisos es aditivo: tras reconciliar con la imagen nueva, la
  base tiene códigos que la imagen anterior no conoce y el preflight la rechaza.
  La lista sale del código anterior (`git checkout <tag-anterior>` +
  `npm run authz:check` imprime `sobra en la base: <code>`), pero esa lista sirve
  para **planear la restauración**, no para borrar filas a mano.
- Las constraints que la release estrechó tienen su inverso documentado en el
  propio archivo de la migración (por ejemplo
  `20261214213000_shifts_closed_interval_exclusion`), pero aplicar ese inverso
  a mano deja el ledger mintiendo: la fila sigue aplicada mientras el esquema ya
  no coincide, y el siguiente `migrate deploy` no la vuelve a ejecutar.
- `npx prisma migrate resolve --rolled-back <migración>` solo sirve para una
  migración **fallida**, nunca para una aplicada con éxito.
- Borrar datos o permisos sin respaldo es irreversible y no queda auditado. Si
  de verdad hace falta una reversión parcial, se prepara como una migración
  compensatoria revisada, con su propio respaldo y ventana coordinada.

## Checklist de verificación post-reversión

```bash
npm run authz:check          # debe salir 0 con el código de la imagen EN PRODUCCIÓN
curl -fsS "$API/health/ready"            # base y PDP en verde
npm run db:verify-constraints            # constraints e índices del esquema vigente
```

Y una prueba funcional por rol: iniciar sesión, abrir una ruta con
`@RequiresCapability` (por ejemplo lanzar una convocatoria) y confirmar que un
permiso retirado responde 403 en lugar de 500.
