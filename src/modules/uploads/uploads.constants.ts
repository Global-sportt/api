/**
 * Tipos de imagen aceptados y su extensión canónica.
 *
 * La extensión se deriva del `content-type`, nunca del nombre que manda el
 * cliente: la key la construye el servidor y siempre termina en una extensión
 * conocida, así que un `image/svg+xml` (o un HTML disfrazado) no puede
 * aterrizar en el bucket.
 */
export const IMAGE_EXTENSIONS: Readonly<Record<string, string>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/** Destinos de imagen de una sede. */
export const TENANT_UPLOAD_KINDS = ['establishment', 'space'] as const;

export type TenantUploadKind = (typeof TENANT_UPLOAD_KINDS)[number];

/**
 * Tipos admitidos para el banner de Marketing: la plantilla de WhatsApp solo
 * garantiza cabeceras de imagen con JPEG o PNG estáticos (WebP animado se
 * rechaza y Graph v20.0 no confirma WebP en cabeceras de plantilla).
 */
export const MARKETING_BANNER_CONTENT_TYPES = [
  'image/jpeg',
  'image/png',
] as const;
export const MARKETING_BANNER_CONTENT_TYPE_MESSAGE =
  'contentType debe ser image/jpeg o image/png para el banner de Marketing.';

/**
 * Tope del banner de Marketing: la Cloud API de WhatsApp acepta imágenes de
 * hasta 5 MB y el banner viaja como cabecera de la plantilla. 5 000 000 bytes
 * cubre tanto 5×10⁶ como 5 MiB (5 242 880) y es menor que el tope general.
 */
export const MARKETING_BANNER_MAX_BYTES = 5_000_000;
