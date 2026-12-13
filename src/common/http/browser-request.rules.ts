import {
  DOCUMENT_DEST,
  EMPTY_DEST,
  normalizeOrigin,
  readHeaderValue,
  readSecFetchMetadata,
  SUBRESOURCE_DEST_SET,
} from './request-origin';

/**
 * Reglas del portal web, en una función pura para poder probarlas con objetos
 * de petición mínimos. Se evalúan antes del controlador y solo con lo que la
 * propia petición demuestra:
 *
 * - `Origin`: la lista de orígenes exactos del front (sin comodines).
 * - `Sec-Fetch-Site|Mode|Dest`: procedencia del navegador.
 * - Cookie de refresco: transporte del portal (los clientes móviles envían el
 *   refresh token en el body).
 *
 * Nunca se exige `Sec-Fetch-*`: la app móvil y los webhooks firmados se
 * identifican por su token o su firma, no por cabeceras de navegador.
 */

export const SAFE_METHODS: ReadonlySet<string> = new Set([
  'GET',
  'HEAD',
  'OPTIONS',
]);

export type BrowserRequestCode =
  | 'CSRF_ORIGIN_REJECTED'
  | 'BROWSER_METADATA_INVALID'
  | 'CROSS_SITE_REQUEST_REJECTED'
  | 'OPAQUE_REQUEST_REJECTED'
  | 'SUBRESOURCE_REQUEST_REJECTED'
  | 'ORIGIN_REQUIRED';

export type BrowserRequestVerdict =
  | { allow: true }
  | {
      allow: false;
      status: number;
      code: BrowserRequestCode;
      message: string;
    };

export interface BrowserRequestInput {
  /** Método HTTP en mayúsculas. */
  method: string;
  /** `Origin` tal como llegó, si llegó. */
  origin?: string;
  headers?: Record<string, unknown>;
  /** Orígenes exactos permitidos (portal + API pública). */
  allowedOrigins: ReadonlySet<string>;
  /** Trae la cookie de refresco: transporte del portal. */
  hasSessionCookie: boolean;
  /**
   * Access token con la audiencia del portal. Junto con la cookie identifica
   * una sesión web: sin `Origin` ni metadatos de navegador se rechaza.
   */
  portalAudience?: boolean;
  /**
   * Rutas con su propio contrato de autenticación: webhooks firmados (firma
   * `x_signature`) y el callback OAuth (state + nonce + PKCE). El navegador no
   * puede aportar `Origin` en ellos y la firma/state es la credencial real.
   */
  exempt: boolean;
}

const ALLOW: BrowserRequestVerdict = { allow: true };

function deny(
  status: number,
  code: BrowserRequestCode,
  message: string,
): BrowserRequestVerdict {
  return { allow: false, status, code, message };
}

export function evaluateBrowserRequest(
  input: BrowserRequestInput,
): BrowserRequestVerdict {
  const { method, headers, allowedOrigins, exempt } = input;
  const upperMethod = method.toUpperCase();

  // 1. Contratos propios: webhook firmado y callback OAuth.
  if (exempt) return ALLOW;

  // 2. El preflight del navegador se responde en la capa CORS, como siempre.
  if (upperMethod === 'OPTIONS') return ALLOW;

  // 3. Origen: si viene, debe ser exactamente uno de los del front.
  //    `Origin: null` (iframe sandbox, file://) tampoco es un origen válido.
  const rawOrigin = input.origin ?? readHeaderValue(headers, 'origin');
  if (rawOrigin !== undefined) {
    const normalized = normalizeOrigin(rawOrigin);
    if (!normalized || !allowedOrigins.has(normalized)) {
      return deny(
        403,
        'CSRF_ORIGIN_REJECTED',
        'El origen de la petición no está permitido.',
      );
    }
  }

  // 4. Metadatos del navegador: solo se validan si el cliente los envía.
  const fetch = readSecFetchMetadata(headers);
  if (fetch.present) {
    if (!fetch.valid) {
      return deny(
        400,
        'BROWSER_METADATA_INVALID',
        `Cabecera de procedencia inválida: ${fetch.invalidHeader ?? 'Sec-Fetch'}.`,
      );
    }

    if (fetch.mode === 'websocket') {
      return deny(
        403,
        'BROWSER_METADATA_INVALID',
        'La API no atiende peticiones por WebSocket.',
      );
    }

    if (fetch.mode === 'no-cors') {
      return deny(
        403,
        'OPAQUE_REQUEST_REJECTED',
        'La API no admite peticiones opacas (no-cors).',
      );
    }

    const dest = fetch.dest;
    if (dest && dest !== EMPTY_DEST && dest !== DOCUMENT_DEST) {
      if (SUBRESOURCE_DEST_SET.has(dest)) {
        return deny(
          403,
          'SUBRESOURCE_REQUEST_REJECTED',
          'La API no se consume como subrecurso del navegador.',
        );
      }
      return deny(
        403,
        'BROWSER_METADATA_INVALID',
        'Destino de petición no admitido por la API.',
      );
    }

    // Cross-site solo se admite como navegación de solo lectura: un POST de
    // formulario desde otro sitio es login/logout CSRF y se rechaza aquí.
    if (
      fetch.site === 'cross-site' &&
      !isCrossSiteReadNavigation(fetch.mode, dest, upperMethod)
    ) {
      return deny(
        403,
        'CROSS_SITE_REQUEST_REJECTED',
        'La petición cruza sitios y no es una navegación de solo lectura.',
      );
    }
  }

  // 5. Procedencia de la sesión web: el portal se reconoce por su cookie de
  //    refresco o por la audiencia firmada de su access token. Una petición de
  //    portal sin `Origin` ni `Sec-Fetch-*` no demuestra venir del navegador y
  //    se rechaza; con cualquiera de las dos evidencias pasa.
  //    La app móvil (audiencia propia, token en el body) y los webhooks
  //    firmados no llevan cookie ni esta audiencia y no se ven afectados.
  const portalSession = input.hasSessionCookie || input.portalAudience === true;
  if (portalSession && rawOrigin === undefined && !fetch.present) {
    return deny(
      403,
      'ORIGIN_REQUIRED',
      'La petición de sesión del portal debe declarar su origen o procedencia.',
    );
  }

  // 6. CSRF de transporte: el portal escribe con la cookie de refresco, así
  //    que un método que muta estado debe traer el `Origin` exacto del front.
  //    Los clientes con bearer/body no llevan esta cookie y no se ven afectados.
  if (
    input.hasSessionCookie &&
    !SAFE_METHODS.has(upperMethod) &&
    rawOrigin === undefined
  ) {
    return deny(
      403,
      'ORIGIN_REQUIRED',
      'La petición con cookies de sesión debe declarar su origen.',
    );
  }

  return ALLOW;
}

function isCrossSiteReadNavigation(
  mode: string | undefined,
  dest: string | undefined,
  method: string,
): boolean {
  return (
    mode === 'navigate' && dest === DOCUMENT_DEST && SAFE_METHODS.has(method)
  );
}
