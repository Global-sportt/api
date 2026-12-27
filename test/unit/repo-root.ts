import { resolve } from 'node:path';

/**
 * Raíz del repositorio (`api/`).
 *
 * Las pruebas viven centralizadas en `test/unit` con la misma forma de árbol
 * que `src`, así que los artefactos que no son código fuente (políticas Cerbos,
 * portadas estáticas, `package.json`, `scripts/`) se anclan aquí en vez de
 * encadenar `..` según la profundidad de la carpeta del spec.
 */
export const REPO_ROOT = resolve(__dirname, '..', '..');
