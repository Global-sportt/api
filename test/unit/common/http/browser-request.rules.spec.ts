import {
  evaluateBrowserRequest,
  type BrowserRequestInput,
} from '@/common/http/browser-request.rules';

const ALLOWED = new Set(['http://localhost:5173', 'https://app.example.com']);

function input(overrides: Partial<BrowserRequestInput> = {}): BrowserRequestInput {
  return {
    method: 'POST',
    origin: 'http://localhost:5173',
    headers: {
      origin: 'http://localhost:5173',
      'sec-fetch-site': 'same-site',
      'sec-fetch-mode': 'cors',
      'sec-fetch-dest': 'empty',
    },
    allowedOrigins: ALLOWED,
    hasSessionCookie: false,
    portalAudience: false,
    exempt: false,
    ...overrides,
  };
}

describe('evaluateBrowserRequest', () => {
  it('permite el preflight del navegador en la capa CORS', () => {
    expect(
      evaluateBrowserRequest(
        input({
          method: 'OPTIONS',
          origin: 'https://evil.example',
          headers: { origin: 'https://evil.example' },
        }),
      ),
    ).toEqual({ allow: true });
  });

  it('permite la llamada del portal con su origen exacto', () => {
    expect(evaluateBrowserRequest(input())).toEqual({ allow: true });
  });

  it('rechaza un origen ajeno', () => {
    expect(
      evaluateBrowserRequest(
        input({ origin: 'https://evil.example', headers: {} }),
      ),
    ).toMatchObject({
      allow: false,
      status: 403,
      code: 'CSRF_ORIGIN_REJECTED',
    });
  });

  it('rechaza el origen opaco `null`', () => {
    expect(
      evaluateBrowserRequest(input({ origin: 'null', headers: {} })),
    ).toMatchObject({ allow: false, code: 'CSRF_ORIGIN_REJECTED' });
  });

  it('usa la cabecera Origin cuando no se pasa el campo', () => {
    expect(evaluateBrowserRequest(input({ origin: undefined }))).toEqual({
      allow: true,
    });
  });

  it('permite a la app móvil sin Origin ni metadatos de navegador', () => {
    expect(
      evaluateBrowserRequest(
        input({ origin: undefined, headers: {}, method: 'POST' }),
      ),
    ).toEqual({ allow: true });
  });

  it('exige Origin a un método que muta con cookie de sesión', () => {
    expect(
      evaluateBrowserRequest(
        input({
          origin: undefined,
          headers: {},
          hasSessionCookie: true,
          method: 'POST',
        }),
      ),
    ).toMatchObject({ allow: false, status: 403, code: 'ORIGIN_REQUIRED' });
  });

  it('rechaza una lectura con cookie sin Origin ni metadatos del navegador', () => {
    expect(
      evaluateBrowserRequest(
        input({
          origin: undefined,
          headers: {},
          hasSessionCookie: true,
          method: 'GET',
        }),
      ),
    ).toMatchObject({ allow: false, status: 403, code: 'ORIGIN_REQUIRED' });
  });

  it('permite la lectura con cookie si el navegador envía metadatos', () => {
    expect(
      evaluateBrowserRequest(
        input({
          origin: undefined,
          headers: { 'sec-fetch-site': 'same-origin' },
          hasSessionCookie: true,
          method: 'GET',
        }),
      ),
    ).toEqual({ allow: true });
  });

  it('rechaza la sesión del portal por audiencia sin Origin ni metadatos', () => {
    expect(
      evaluateBrowserRequest(
        input({
          origin: undefined,
          headers: { authorization: 'Bearer a.b.c' },
          hasSessionCookie: false,
          portalAudience: true,
          method: 'POST',
        }),
      ),
    ).toMatchObject({ allow: false, status: 403, code: 'ORIGIN_REQUIRED' });
  });

  it('permite la sesión del portal por audiencia con metadatos del navegador', () => {
    expect(
      evaluateBrowserRequest(
        input({
          origin: undefined,
          headers: {
            authorization: 'Bearer a.b.c',
            'sec-fetch-site': 'same-origin',
            'sec-fetch-mode': 'cors',
            'sec-fetch-dest': 'empty',
          },
          portalAudience: true,
          method: 'POST',
        }),
      ),
    ).toEqual({ allow: true });
  });

  it('no afecta a un cliente móvil autenticado sin cabeceras de navegador', () => {
    expect(
      evaluateBrowserRequest(
        input({
          origin: undefined,
          headers: { authorization: 'Bearer a.b.c' },
          hasSessionCookie: false,
          portalAudience: false,
          method: 'POST',
        }),
      ),
    ).toEqual({ allow: true });
  });

  it('permite la escritura del portal con cookie y Origin exacto', () => {
    expect(
      evaluateBrowserRequest(input({ hasSessionCookie: true, method: 'DELETE' })),
    ).toEqual({ allow: true });
  });

  it('rechaza un POST cross-site', () => {
    expect(
      evaluateBrowserRequest(
        input({
          headers: {
            origin: 'http://localhost:5173',
            'sec-fetch-site': 'cross-site',
            'sec-fetch-mode': 'cors',
            'sec-fetch-dest': 'empty',
          },
        }),
      ),
    ).toMatchObject({
      allow: false,
      status: 403,
      code: 'CROSS_SITE_REQUEST_REJECTED',
    });
  });

  it('permite la navegación cross-site de solo lectura', () => {
    expect(
      evaluateBrowserRequest(
        input({
          method: 'GET',
          hasSessionCookie: true,
          headers: {
            origin: 'http://localhost:5173',
            'sec-fetch-site': 'cross-site',
            'sec-fetch-mode': 'navigate',
            'sec-fetch-dest': 'document',
          },
        }),
      ),
    ).toEqual({ allow: true });
  });

  it('rechaza un formulario cross-site que muta estado', () => {
    expect(
      evaluateBrowserRequest(
        input({
          origin: undefined,
          method: 'POST',
          headers: {
            'sec-fetch-site': 'cross-site',
            'sec-fetch-mode': 'navigate',
            'sec-fetch-dest': 'document',
          },
        }),
      ),
    ).toMatchObject({ allow: false, code: 'CROSS_SITE_REQUEST_REJECTED' });
  });

  it('rechaza peticiones opacas no-cors', () => {
    expect(
      evaluateBrowserRequest(
        input({
          headers: {
            origin: 'http://localhost:5173',
            'sec-fetch-site': 'same-site',
            'sec-fetch-mode': 'no-cors',
            'sec-fetch-dest': 'empty',
          },
        }),
      ),
    ).toMatchObject({ allow: false, code: 'OPAQUE_REQUEST_REJECTED' });
  });

  it('rechaza WebSocket', () => {
    expect(
      evaluateBrowserRequest(
        input({
          headers: {
            origin: 'http://localhost:5173',
            'sec-fetch-site': 'same-site',
            'sec-fetch-mode': 'websocket',
            'sec-fetch-dest': 'empty',
          },
        }),
      ),
    ).toMatchObject({ allow: false, code: 'BROWSER_METADATA_INVALID' });
  });

  it('rechaza la API consumida como subrecurso', () => {
    expect(
      evaluateBrowserRequest(
        input({
          method: 'GET',
          headers: {
            origin: 'http://localhost:5173',
            'sec-fetch-site': 'same-site',
            'sec-fetch-mode': 'cors',
            'sec-fetch-dest': 'image',
          },
        }),
      ),
    ).toMatchObject({ allow: false, code: 'SUBRESOURCE_REQUEST_REJECTED' });
  });

  it('rechaza metadatos con valores fuera del estándar', () => {
    expect(
      evaluateBrowserRequest(
        input({
          headers: {
            origin: 'http://localhost:5173',
            'sec-fetch-site': 'intranet',
          },
        }),
      ),
    ).toMatchObject({
      allow: false,
      status: 400,
      code: 'BROWSER_METADATA_INVALID',
    });
  });

  it('exime webhooks firmados y callback OAuth de Origin y metadatos', () => {
    expect(
      evaluateBrowserRequest(
        input({
          origin: 'https://pasarela.example',
          headers: {},
          exempt: true,
          method: 'POST',
        }),
      ),
    ).toEqual({ allow: true });
  });

  it('compatibilidad: un cliente API sin cabeceras de navegador pasa', () => {
    expect(
      evaluateBrowserRequest(
        input({
          origin: undefined,
          headers: { 'content-type': 'application/json' },
          method: 'PUT',
        }),
      ),
    ).toEqual({ allow: true });
  });
});
