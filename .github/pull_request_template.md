# Pull Request

## Rama

`feature/<dominio-funcional>` — sin identificadores internos de seguimiento.

## Objetivo

<!-- Qué problema resuelve y por qué ahora. -->

## Tareas

- Refs: CU-<id>
- Hito: <!-- enlace o nombre del hito -->

## Cambios

-

## Pruebas

| Comando | Resultado |
|---|---|
| `npm run typecheck` | |
| `npm run lint` | |
| `npx ts-node scripts/ci/check-architecture.ts --check` | |
| `npm test -- --runInBand` | |
| `E2E_REAL_CERBOS=1 npm run test:e2e` | |
| `cerbos compile cerbos --tests` | |
| `npm run build` | |
| `bash scripts/ci/check-migration-drift.sh` | |

## Evidencia

<!-- Salidas reales, enlace del run de CI, consultas SQL. -->

## Riesgos / residuales

-

## Checklist

- [ ] Rama propia y commits atómicos con Conventional Commits
- [ ] Sin secretos, sin servicios externos ni credenciales versionadas
- [ ] Ningún PR sube el presupuesto de arquitectura: `architecture-baseline.json`
      solo baja con `--update` o se traslada con `--move` en una extracción
- [ ] Si es una feature nueva, añade un colaborador; no suma líneas al servicio
      existente
- [ ] Migraciones revisadas; deriva de esquema verificada
- [ ] Typecheck, lint, unitarios, e2e con Cerbos real y build ejecutados
- [ ] PR apunta a `develop` y está vinculado a la tarea de ClickUp
- [ ] Si el PR necesita medición de mutación, label `mutation` (quitarla y
      volver a ponerla tras un push); un PR normal no la lleva
- [ ] Aprobación independiente registrada (no autoaprobación)
