import type { AppConfigService } from '@/config/app-config.service';
import type { AppLogger } from '@/common/logging/app-logger.service';
import { GeocodingService } from '@/modules/geocoding/geocoding.service';
import { ADDRESS, CITY, SECRET_ADDRESS } from './mocks/geocoding-fixtures';


function config(overrides: Record<string, unknown> = {}): AppConfigService {
  return {
    env: {
      GEOCODING_PROVIDER: 'mapbox',
      GEOCODING_API_KEY: 'sk.test-token',
      GEOCODING_TIMEOUT_MS: 3000,
      GEOCODING_COUNTRY: 'co',
      ...overrides,
    },
  } as unknown as AppConfigService;
}

function logger(): AppLogger {
  return {
    raw: { warn: jest.fn(), info: jest.fn(), error: jest.fn() },
  } as unknown as AppLogger;
}

function mapboxBody() {
  return {
    features: [
      {
        properties: {
          feature_type: 'address',
          coordinates: {
            latitude: 4.6533,
            longitude: -74.0836,
            accuracy: 'rooftop',
          },
          match_code: { confidence: 'exact' },
          context: { place: { name: CITY } },
        },
      },
    ],
  };
}

describe('GeocodingService', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('queda deshabilitado sin clave y no llama al proveedor', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    const service = new GeocodingService(
      config({ GEOCODING_API_KEY: undefined }),
      logger(),
    );

    expect(service.enabled).toBe(false);
    await expect(
      service.geocode({ address: ADDRESS, city: CITY }),
    ).resolves.toEqual({
      status: 'unavailable',
      latitude: null,
      longitude: null,
      city: null,
      reason: 'not_configured',
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('también queda deshabilitado con GEOCODING_PROVIDER=none', () => {
    const service = new GeocodingService(
      config({ GEOCODING_PROVIDER: 'none' }),
      logger(),
    );

    expect(service.enabled).toBe(false);
    expect(service.providerName).toBeNull();
  });

  it('devuelve ok con las coordenadas y la ciudad del proveedor', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => mapboxBody(),
    } as Response);
    const service = new GeocodingService(config(), logger());

    await expect(
      service.geocode({ address: ADDRESS, city: CITY }),
    ).resolves.toEqual({
      status: 'ok',
      latitude: 4.6533,
      longitude: -74.0836,
      city: CITY,
      reason: null,
    });
    expect(service.providerName).toBe('mapbox');
  });

  it('convierte un error del proveedor en failed y audita sin la dirección', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: false,
      status: 503,
    } as Response);
    const log = logger();
    const service = new GeocodingService(config(), log);

    await expect(
      service.geocode({ address: SECRET_ADDRESS, city: CITY }),
    ).resolves.toMatchObject({ status: 'failed', reason: 'provider_error' });

    const [payload] = (log.raw.warn as jest.Mock).mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(payload).toMatchObject({
      event: 'geocoding.failed',
      provider: 'mapbox',
      reason: 'provider_error',
    });
    expect(JSON.stringify(payload)).not.toContain('Calle Secreta');
    expect(JSON.stringify(payload)).not.toContain('sk.test-token');
  });

  it('clasifica el timeout sin propagar la excepción', async () => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(
        Object.assign(new Error('aborted'), { name: 'TimeoutError' }),
      );
    const service = new GeocodingService(config(), logger());

    await expect(
      service.geocode({ address: ADDRESS, city: CITY }),
    ).resolves.toMatchObject({ status: 'failed', reason: 'timeout' });
  });

  it('rechaza una consulta vacía o demasiado larga sin llamar al proveedor', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    const service = new GeocodingService(config(), logger());

    await expect(
      service.geocode({ address: '   ', city: CITY }),
    ).resolves.toMatchObject({ status: 'failed', reason: 'no_result' });
    await expect(
      service.geocode({ address: 'x'.repeat(500), city: CITY }),
    ).resolves.toMatchObject({ status: 'failed', reason: 'no_result' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
