import {
  buildMapboxForwardUrl,
  MapboxGeocodingProvider,
  parseMapboxForwardResponse,
} from '@/modules/geocoding/mapbox-geocoding.provider';
import { ADDRESS, CITY, FULL_ADDRESS, NEIGHBORHOOD, TEST_ADDRESS } from './mocks/geocoding-fixtures';


function feature(overrides: {
  confidence?: string;
  featureType?: string;
  accuracy?: string;
  latitude?: number | null;
  longitude?: number | null;
  place?: string | null;
} = {}) {
  const coordinates: Record<string, unknown> = {
    latitude: overrides.latitude === undefined ? 4.6533 : overrides.latitude,
    longitude: overrides.longitude === undefined ? -74.0836 : overrides.longitude,
  };
  if (overrides.accuracy) coordinates.accuracy = overrides.accuracy;

  return {
    properties: {
      feature_type: overrides.featureType ?? 'address',
      coordinates,
      match_code: { confidence: overrides.confidence ?? 'exact' },
      context: {
        place: {
          name: overrides.place === undefined ? CITY : overrides.place,
        },
      },
    },
  };
}

describe('parseMapboxForwardResponse', () => {
  it('acepta una dirección exacta y extrae coordenadas y ciudad', () => {
    expect(parseMapboxForwardResponse({ features: [feature()] })).toEqual({
      ok: true,
      result: { latitude: 4.6533, longitude: -74.0836, city: CITY },
    });
  });

  it('cae a locality o district cuando falta place', () => {
    const body = {
      features: [
        {
          properties: {
            feature_type: 'street',
            coordinates: { latitude: 6.2, longitude: -75.5, accuracy: 'point' },
            match_code: { confidence: 'high' },
            context: { locality: { name: NEIGHBORHOOD } },
          },
        },
      ],
    };

    expect(parseMapboxForwardResponse(body)).toMatchObject({
      ok: true,
      result: { city: NEIGHBORHOOD },
    });
  });

  it('descarta país, región, código postal y ciudad como punto de sede', () => {
    const features = [
      feature({ featureType: 'country' }),
      feature({ featureType: 'region' }),
      feature({ featureType: 'postcode' }),
      feature({ featureType: 'place' }),
      feature({ featureType: 'locality' }),
      feature({ featureType: 'district' }),
    ];

    expect(parseMapboxForwardResponse({ features })).toEqual({
      ok: false,
      reason: 'low_confidence',
    });
  });

  it('descarta coincidencias de confianza baja', () => {
    expect(
      parseMapboxForwardResponse({ features: [feature({ confidence: 'low' })] }),
    ).toEqual({ ok: false, reason: 'low_confidence' });
  });

  it('descarta coordenadas fuera de rango o sin par', () => {
    expect(
      parseMapboxForwardResponse({
        features: [feature({ latitude: 120 }), feature({ longitude: null })],
      }),
    ).toEqual({ ok: false, reason: 'low_confidence' });
  });

  it('informa no_result cuando no hay candidatos', () => {
    expect(parseMapboxForwardResponse({ features: [] })).toEqual({
      ok: false,
      reason: 'no_result',
    });
    expect(parseMapboxForwardResponse(null)).toEqual({
      ok: false,
      reason: 'provider_error',
    });
  });
});

describe('buildMapboxForwardUrl', () => {
  it('usa geocodificación permanente y mantiene la clave en la URL de servidor', () => {
    const url = new URL(
      buildMapboxForwardUrl(
        { address: TEST_ADDRESS, city: CITY },
        { apiKey: 'sk.test-token', country: 'co', language: 'es' },
      ),
    );

    expect(url.pathname).toBe('/search/geocode/v6/forward');
    expect(url.searchParams.get('q')).toBe(FULL_ADDRESS);
    expect(url.searchParams.get('country')).toBe('co');
    expect(url.searchParams.get('language')).toBe('es');
    expect(url.searchParams.get('permanent')).toBe('true');
    expect(url.searchParams.get('types')).toBe('address,street');
    expect(url.searchParams.get('access_token')).toBe('sk.test-token');
  });
});

describe('MapboxGeocodingProvider', () => {
  const options = {
    apiKey: 'sk.test-token',
    timeoutMs: 50,
    country: 'co',
  };

  it('devuelve el resultado del proveedor con un fetch inyectado', async () => {
    const fetchImpl = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ features: [feature()] }),
    });
    const provider = new MapboxGeocodingProvider({ ...options, fetchImpl });

    await expect(
      provider.geocode({ address: ADDRESS, city: CITY }),
    ).resolves.toMatchObject({ ok: true });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('clasifica una respuesta HTTP no exitosa como provider_error', async () => {
    const provider = new MapboxGeocodingProvider({
      ...options,
      fetchImpl: jest.fn().mockResolvedValue({ ok: false, status: 500 }),
    });

    await expect(
      provider.geocode({ address: ADDRESS, city: CITY }),
    ).resolves.toEqual({ ok: false, reason: 'provider_error' });
  });

  it('clasifica el aborto por timeout sin lanzar', async () => {
    const abort = Object.assign(new Error('aborted'), { name: 'TimeoutError' });
    const provider = new MapboxGeocodingProvider({
      ...options,
      fetchImpl: jest.fn().mockRejectedValue(abort),
    });

    await expect(
      provider.geocode({ address: ADDRESS, city: CITY }),
    ).resolves.toEqual({ ok: false, reason: 'timeout' });
  });

  it('clasifica un JSON inválido como provider_error', async () => {
    const provider = new MapboxGeocodingProvider({
      ...options,
      fetchImpl: jest.fn().mockResolvedValue({
        ok: true,
        json: async () => {
          throw new Error('not json');
        },
      }),
    });

    await expect(
      provider.geocode({ address: ADDRESS, city: CITY }),
    ).resolves.toEqual({ ok: false, reason: 'provider_error' });
  });
});
