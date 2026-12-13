/**
 * Cliente del que proviene una sesión. Vive en `common` para que la
 * configuración y los tipos de Express no dependan del módulo de auth.
 *
 * El valor lo determina el servidor (audiencia firmada del token o transporte
 * de la petición), nunca un campo declarado por el llamante.
 */
export type ClientType = 'web' | 'mobile';

export const CLIENT_TYPES: readonly ClientType[] = ['web', 'mobile'];

export function isClientType(value: unknown): value is ClientType {
  return value === 'web' || value === 'mobile';
}
