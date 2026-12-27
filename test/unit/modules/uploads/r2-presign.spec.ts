import {
  buildCanonicalUri,
  encodeRfc3986,
  presignR2Request,
} from '@/modules/uploads/r2-presign';
import { R2_ENDPOINT, R2_ENDPOINT_WITH_FRAGMENT, R2_ENDPOINT_WITH_PATH, R2_ENDPOINT_WITH_QUERY, R2_ENDPOINT_WITH_SLASH, R2_INSECURE_ENDPOINT } from './mocks/upload-fixtures';


// Vector congelado: firma SigV4 con fecha fija. Verificado contra `aws4`
// (misma canonical request y misma cadena de HMAC), así que un cambio en el
// algoritmo rompe este test aunque el resto compile.
const FROZEN = {
  endpoint: R2_ENDPOINT,
  bucket: 'reservas-media',
  objectKey:
    'establishments/e1/profile/6f1c0f9e-1a2b-4c3d-8e9f-0123456789ab.jpg',
  accessKeyId: 'AKIDEXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
  expiresInSeconds: 300,
  headers: { 'content-type': 'image/jpeg' },
  now: new Date('2026-12-13T12:00:00.000Z'),
};

describe('r2-presign', () => {
  it('firma una URL PUT estable para un vector fijo', () => {
    const signed = presignR2Request(FROZEN);

    expect(signed.url).toBe(
      'https://acct123.r2.cloudflarestorage.com/reservas-media/establishments/e1/profile/6f1c0f9e-1a2b-4c3d-8e9f-0123456789ab.jpg?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIDEXAMPLE%2F20261213%2Fauto%2Fs3%2Faws4_request&X-Amz-Date=20261213T120000Z&X-Amz-Expires=300&X-Amz-SignedHeaders=content-type%3Bhost&X-Amz-Signature=36ecdeb8aece93832866fcdaf87334da435cc0d0e5905ab5453aafecc6bdba8a',
    );
    expect(signed.headers).toEqual({ 'Content-Type': 'image/jpeg' });
    expect(signed.expiresAt.toISOString()).toBe('2026-12-13T12:05:00.000Z');
  });

  it('no expone el secreto en la URL firmada', () => {
    const signed = presignR2Request(FROZEN);
    expect(signed.url).not.toContain(FROZEN.secretAccessKey);
  });

  it('rechaza vidas fuera del rango permitido (60-900 s)', () => {
    expect(() =>
      presignR2Request({ ...FROZEN, expiresInSeconds: 0 }),
    ).toThrow(/expiresInSeconds/);
    expect(() =>
      presignR2Request({ ...FROZEN, expiresInSeconds: 901 }),
    ).toThrow(/expiresInSeconds/);
  });

  it('exige endpoint https', () => {
    expect(() =>
      presignR2Request({ ...FROZEN, endpoint: R2_INSECURE_ENDPOINT }),
    ).toThrow(/https/);
  });

  it('rechaza un endpoint con ruta, query o fragmento', () => {
    for (const endpoint of [
      R2_ENDPOINT_WITH_PATH,
      R2_ENDPOINT_WITH_QUERY,
      R2_ENDPOINT_WITH_FRAGMENT,
    ]) {
      expect(() => presignR2Request({ ...FROZEN, endpoint })).toThrow(
        /no puede incluir/,
      );
    }

    // La barra final es solo normalización, no una ruta.
    expect(() =>
      presignR2Request({
        ...FROZEN,
        endpoint: R2_ENDPOINT_WITH_SLASH,
      }),
    ).not.toThrow();
  });

  it('codifica la key y el bucket según RFC 3986', () => {
    expect(buildCanonicalUri('bucket', 'a b/c+d.jpg')).toBe(
      '/bucket/a%20b/c%2Bd.jpg',
    );
    expect(encodeRfc3986("a!b'c(d)*")).toBe('a%21b%27c%28d%29%2A');
  });
});
