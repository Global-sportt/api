import {
  hasBrowserEvidence,
  normalizeOrigin,
  parseOriginList,
  readHeaderValue,
  readSecFetchMetadata,
} from '@/common/http/request-origin';
import { ADMIN_LOGIN_URL, APP_ORIGIN, APP_ORIGIN_NORMALIZED, APP_ORIGIN_WITH_FRAGMENT, APP_ORIGIN_WITH_PATH, APP_ORIGIN_WITH_PORT, APP_ORIGIN_WITH_QUERY, APP_TEST_ORIGIN, GENERIC_CREDENTIALS_URL, LOCAL_WEB_APP_URL, ORIGIN_LIST, TEST_ORIGIN_A, TEST_ORIGIN_B, WILDCARD_ORIGIN } from '../mocks/common-fixtures';


describe('request-origin', () => {
  describe('normalizeOrigin', () => {
    it('acepta orígenes exactos y los normaliza', () => {
      expect(normalizeOrigin(LOCAL_WEB_APP_URL)).toBe(
        LOCAL_WEB_APP_URL,
      );
      expect(normalizeOrigin(APP_ORIGIN_NORMALIZED)).toBe(
        APP_ORIGIN,
      );
      expect(normalizeOrigin('  https://app.example.com:8443  ')).toBe(
        APP_ORIGIN_WITH_PORT,
      );
    });

    it('rechaza comodines, rutas, consultas, fragmentos y credenciales', () => {
      expect(normalizeOrigin('*')).toBeNull();
      expect(normalizeOrigin(WILDCARD_ORIGIN)).toBeNull();
      expect(normalizeOrigin(APP_ORIGIN_WITH_PATH)).toBeNull();
      expect(normalizeOrigin(APP_ORIGIN_WITH_QUERY)).toBeNull();
      expect(normalizeOrigin(APP_ORIGIN_WITH_FRAGMENT)).toBeNull();
      expect(normalizeOrigin(GENERIC_CREDENTIALS_URL)).toBeNull();
      expect(normalizeOrigin('null')).toBeNull();
      expect(normalizeOrigin('file:///tmp/index.html')).toBeNull();
      expect(normalizeOrigin('ftp://example.com')).toBeNull();
      expect(normalizeOrigin('')).toBeNull();
    });
  });

  describe('parseOriginList', () => {
    it('separa válidos, inválidos y deduplica', () => {
      const parsed = parseOriginList(
        ORIGIN_LIST,
      );
      expect(parsed.origins).toEqual([APP_TEST_ORIGIN]);
      expect(parsed.invalid).toEqual(['*', ADMIN_LOGIN_URL]);
    });

    it('ignora entradas vacías', () => {
      expect(parseOriginList(' , ,https://app.test, ')).toEqual({
        origins: [APP_TEST_ORIGIN],
        invalid: [],
      });
    });
  });

  describe('readHeaderValue', () => {
    it('lee cabeceras string, array y ausentes', () => {
      expect(readHeaderValue({ origin: TEST_ORIGIN_A }, 'origin')).toBe(
        TEST_ORIGIN_A,
      );
      expect(
        readHeaderValue({ origin: [TEST_ORIGIN_A, TEST_ORIGIN_B] }, 'origin'),
      ).toBe(TEST_ORIGIN_A);
      expect(readHeaderValue({}, 'origin')).toBeUndefined();
      expect(readHeaderValue(undefined, 'origin')).toBeUndefined();
      expect(readHeaderValue({ origin: [] }, 'origin')).toBeUndefined();
    });
  });

  describe('readSecFetchMetadata', () => {
    it('sin cabeceras no hay evidencia de navegador', () => {
      expect(readSecFetchMetadata({})).toEqual({ present: false, valid: true });
      expect(hasBrowserEvidence({})).toBe(false);
    });

    it('lee site, mode y dest válidos', () => {
      const meta = readSecFetchMetadata({
        'sec-fetch-site': 'same-site',
        'sec-fetch-mode': 'cors',
        'sec-fetch-dest': 'empty',
      });
      expect(meta).toMatchObject({
        present: true,
        valid: true,
        site: 'same-site',
        mode: 'cors',
        dest: 'empty',
      });
      expect(hasBrowserEvidence({ 'sec-fetch-site': 'same-site' })).toBe(true);
    });

    it('marca inválido un valor fuera del estándar', () => {
      const meta = readSecFetchMetadata({ 'sec-fetch-site': 'intranet' });
      expect(meta).toMatchObject({
        present: true,
        valid: false,
        invalidHeader: 'sec-fetch-site',
        invalidValue: 'intranet',
      });
    });

    it('acepta valores en mayúsculas y con espacios', () => {
      const meta = readSecFetchMetadata({ 'sec-fetch-mode': ' CORS ' });
      expect(meta.mode).toBe('cors');
      expect(meta.valid).toBe(true);
    });
  });
});
