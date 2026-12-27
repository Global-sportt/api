import {
  hasBrowserEvidence,
  normalizeOrigin,
  parseOriginList,
  readHeaderValue,
  readSecFetchMetadata,
} from '@/common/http/request-origin';

describe('request-origin', () => {
  describe('normalizeOrigin', () => {
    it('acepta orígenes exactos y los normaliza', () => {
      expect(normalizeOrigin('http://localhost:5173')).toBe(
        'http://localhost:5173',
      );
      expect(normalizeOrigin('https://APP.Example.com/')).toBe(
        'https://app.example.com',
      );
      expect(normalizeOrigin('  https://app.example.com:8443  ')).toBe(
        'https://app.example.com:8443',
      );
    });

    it('rechaza comodines, rutas, consultas, fragmentos y credenciales', () => {
      expect(normalizeOrigin('*')).toBeNull();
      expect(normalizeOrigin('https://*.example.com')).toBeNull();
      expect(normalizeOrigin('https://app.example.com/app')).toBeNull();
      expect(normalizeOrigin('https://app.example.com/?x=1')).toBeNull();
      expect(normalizeOrigin('https://app.example.com/#x')).toBeNull();
      expect(normalizeOrigin('https://user:pass@example.com')).toBeNull();
      expect(normalizeOrigin('null')).toBeNull();
      expect(normalizeOrigin('file:///tmp/index.html')).toBeNull();
      expect(normalizeOrigin('ftp://example.com')).toBeNull();
      expect(normalizeOrigin('')).toBeNull();
    });
  });

  describe('parseOriginList', () => {
    it('separa válidos, inválidos y deduplica', () => {
      const parsed = parseOriginList(
        'https://app.test, https://app.test/ , *, https://admin.test/login',
      );
      expect(parsed.origins).toEqual(['https://app.test']);
      expect(parsed.invalid).toEqual(['*', 'https://admin.test/login']);
    });

    it('ignora entradas vacías', () => {
      expect(parseOriginList(' , ,https://app.test, ')).toEqual({
        origins: ['https://app.test'],
        invalid: [],
      });
    });
  });

  describe('readHeaderValue', () => {
    it('lee cabeceras string, array y ausentes', () => {
      expect(readHeaderValue({ origin: 'https://a.test' }, 'origin')).toBe(
        'https://a.test',
      );
      expect(
        readHeaderValue({ origin: ['https://a.test', 'https://b.test'] }, 'origin'),
      ).toBe('https://a.test');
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
