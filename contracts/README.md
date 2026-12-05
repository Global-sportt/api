# Contratos de autorización

Artefactos generados desde el código de la API y el PDP real de Cerbos.

| Archivo | Fuente | Uso |
| --- | --- | --- |
| `permission-catalog.json` | `src/common/authz/permissions.ts` | Catálogo de códigos, alcances permitidos y concesiones por grupo. |
| `ui-actions.json` | `src/common/authz/ui-actions.ts` | Acción de UI → recurso/acción de Cerbos → código de permiso. |
| `golden-matrix.json` | Cerbos real + `golden-matrix.ts` | Rol × acción × estado con `policyAllowed`, `transitionAllowed` y `allowed`. |
| `checksums.txt` | Los tres anteriores | Huella SHA-256 para que el front fije la versión que consume. |

## Regenerar

```bash
# Requiere el PDP en CERBOS_URL (por defecto http://127.0.0.1:3592).
npm run authz:contracts

# CI: genera dos veces, exige bytes idénticos y compara con lo committed.
npm run authz:contracts:check
```

El generador ordena catálogo, acciones y celdas antes de serializar. No uses
`JSON.stringify` sobre un objeto sin ordenar: el hash de la matriz cambiaría sin
que cambie ninguna decisión.

La matriz es una muestra contractual de roles, acciones y estados
representativos. Un `allowed: true` no sustituye las comprobaciones vivas de la
API, como `expiresAt` o las transiciones de `BookingsService`; el portal no debe
usarlo como elegibilidad en tiempo real.

## Consumo desde el front

El portal no deriva permisos de roles. Consume los códigos y alcances del
catálogo y evalúa la acción con `ui-actions.json`; la matriz sirve como prueba
contractual de que la UI y Cerbos coinciden, incluida la regla de estado.

Mientras no exista publicación en un registro npm, el front copia los tres JSON
y verifica `checksums.txt` en su CI. Si la API cambia una política, el CI de la
API falla primero (matriz desactualizada) y el del front falla al actualizar la
copia.

## Versión y publicación

`npm run authz:contracts:version` compara el contrato actual con el último tag
estable `authz-contracts-vX.Y.Z` (nunca con un `-next` anterior) y calcula el
bump: quitar o cambiar un permiso/acción es `major`; añadir es `minor`; el resto
es `patch`. En `develop` se publica con `--write --next` y el sufijo
`-next.<run_number>`; en `main`, sin `--next` y creando el tag estable.

La publicación real requiere el registro npm y sus credenciales; no está
incluida en CI todavía.
