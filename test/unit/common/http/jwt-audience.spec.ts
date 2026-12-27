import {
  decodeJwtClaims,
  isPortalAudienceToken,
  readBearerToken,
} from '@/common/http/jwt-audience';

function token(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
    .toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.signature`;
}

describe('jwt-audience', () => {
  it('lee el bearer del header Authorization sin distinguir mayúsculas', () => {
    expect(
      readBearerToken({ authorization: 'Bearer abc.def.ghi' }),
    ).toBe('abc.def.ghi');
    expect(readBearerToken({ authorization: 'bearer  abc' })).toBe('abc');
    expect(readBearerToken({ authorization: 'Basic abc' })).toBeUndefined();
    expect(readBearerToken({})).toBeUndefined();
  });

  it('decodifica la audiencia del token y descarta cuerpos inválidos', () => {
    expect(decodeJwtClaims(token({ aud: 'portal', cli: 'web' }))).toEqual({
      aud: 'portal',
      cli: 'web',
    });
    expect(decodeJwtClaims('no-es-un-jwt')).toBeNull();
    expect(decodeJwtClaims('a.%%%.c')).toBeNull();
  });

  it('identifica la audiencia del portal, también en tokens antiguos sin cli', () => {
    expect(isPortalAudienceToken(token({ aud: 'portal' }), 'portal')).toBe(true);
    expect(isPortalAudienceToken(token({ aud: ['portal'] }), 'portal')).toBe(
      true,
    );
  });

  it('no trata como portal un token móvil ni una audiencia ajena', () => {
    expect(
      isPortalAudienceToken(token({ aud: 'mobile', cli: 'mobile' }), 'portal'),
    ).toBe(false);
    expect(
      isPortalAudienceToken(token({ aud: 'portal', cli: 'mobile' }), 'portal'),
    ).toBe(false);
    expect(isPortalAudienceToken(token({ aud: 'otra' }), 'portal')).toBe(false);
    expect(isPortalAudienceToken(undefined, 'portal')).toBe(false);
  });
});
