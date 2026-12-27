import { JwtService } from '@nestjs/jwt';
import type { AppConfigService } from '@/config/app-config.service';
import { AppError } from '@/common/errors/app-error';
import { TokenService } from '@/modules/auth/services/token.service';

describe('TokenService', () => {
  const secret = 'unit-test-secret-0123456789-abcdefghijklmnopqrstuvwxyz';
  const WEB_AUDIENCE = 'reservas-web-test';
  const MOBILE_AUDIENCE = 'reservas-mobile-test';

  const jwt = new JwtService({
    secret,
    signOptions: {
      algorithm: 'HS256',
      issuer: 'reservas-api-test',
      audience: WEB_AUDIENCE,
    },
    verifyOptions: {
      algorithms: ['HS256'],
      issuer: 'reservas-api-test',
    },
  });
  const config = {
    accessTokenTtlSeconds: 900,
    jwtAudience: WEB_AUDIENCE,
    jwtMobileAudience: MOBILE_AUDIENCE,
    jwtAudiences: [WEB_AUDIENCE, MOBILE_AUDIENCE],
    jwtAudienceFor: (client: 'web' | 'mobile') =>
      client === 'mobile' ? MOBILE_AUDIENCE : WEB_AUDIENCE,
  } as unknown as AppConfigService;
  const service = new TokenService(jwt, config);

  function signLegacyToken(
    audience: string,
    extra: Record<string, unknown> = {},
  ): Promise<string> {
    return jwt.signAsync(
      {
        sub: '11111111-1111-4111-8111-111111111111',
        sid: '22222222-2222-4222-8222-222222222222',
        typ: 'access',
        ...extra,
      },
      { audience },
    );
  }

  it('firma y verifica un access token del portal', async () => {
    const signed = await service.signAccessToken({
      userId: '11111111-1111-4111-8111-111111111111',
      sessionId: '22222222-2222-4222-8222-222222222222',
    });

    expect(signed.expiresIn).toBe(900);
    const principal = await service.verifyAccessToken(signed.token);
    expect(principal).toEqual({
      userId: '11111111-1111-4111-8111-111111111111',
      sessionId: '22222222-2222-4222-8222-222222222222',
      client: 'web',
    });
  });

  it('emite la audiencia móvil cuando la sesión es de la app', async () => {
    const signed = await service.signAccessToken({
      userId: '11111111-1111-4111-8111-111111111111',
      sessionId: '22222222-2222-4222-8222-222222222222',
      client: 'mobile',
    });

    const payload = jwt.decode(signed.token) as { aud?: string; cli?: string };
    expect(payload.aud).toBe(MOBILE_AUDIENCE);
    expect(payload.cli).toBe('mobile');

    const principal = await service.verifyAccessToken(signed.token);
    expect(principal.client).toBe('mobile');
  });

  it('rechaza tokens manipulados', async () => {
    const signed = await service.signAccessToken({
      userId: '11111111-1111-4111-8111-111111111111',
      sessionId: '22222222-2222-4222-8222-222222222222',
    });

    const tampered = `${signed.token.slice(0, -2)}xx`;
    await expect(service.verifyAccessToken(tampered)).rejects.toMatchObject({
      code: 'INVALID_TOKEN',
    });
  });

  it('no acepta un token firmado por otro issuer/audience', async () => {
    const other = new JwtService({
      secret,
      signOptions: {
        algorithm: 'HS256',
        issuer: 'otro-issuer',
        audience: 'otra-audiencia',
      },
    });
    const token = await other.signAsync({
      sub: '11111111-1111-4111-8111-111111111111',
      sid: '22222222-2222-4222-8222-222222222222',
      typ: 'access',
    });

    await expect(service.verifyAccessToken(token)).rejects.toBeInstanceOf(
      AppError,
    );
  });

  it('rechaza un cliente declarado que no coincide con la audiencia firmada', async () => {
    const token = await signLegacyToken(WEB_AUDIENCE, { cli: 'mobile' });

    await expect(service.verifyAccessToken(token)).rejects.toMatchObject({
      code: 'INVALID_TOKEN',
    });
  });

  it('rechaza un cliente desconocido aunque la audiencia sea válida', async () => {
    const token = await signLegacyToken(WEB_AUDIENCE, { cli: 'tablet' });

    await expect(service.verifyAccessToken(token)).rejects.toMatchObject({
      code: 'INVALID_TOKEN',
    });
  });

  it('compatibilidad: un token previo sin `cli` sigue siendo del portal', async () => {
    const token = await signLegacyToken(WEB_AUDIENCE);

    await expect(service.verifyAccessToken(token)).resolves.toMatchObject({
      client: 'web',
    });
  });

  it('compatibilidad: un token previo sin `cli` y audiencia móvil no identifica cliente', async () => {
    const token = await signLegacyToken(MOBILE_AUDIENCE);

    await expect(service.verifyAccessToken(token)).rejects.toMatchObject({
      code: 'INVALID_TOKEN',
    });
  });

  it('rechaza un token sin audiencia', async () => {
    const bare = new JwtService({
      secret,
      signOptions: { algorithm: 'HS256', issuer: 'reservas-api-test' },
    });
    const unsigned = await bare.signAsync({
      sub: '11111111-1111-4111-8111-111111111111',
      sid: '22222222-2222-4222-8222-222222222222',
      typ: 'access',
      cli: 'web',
    });

    await expect(service.verifyAccessToken(unsigned)).rejects.toBeInstanceOf(
      AppError,
    );
  });
});
