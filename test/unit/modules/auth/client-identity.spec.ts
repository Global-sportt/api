import { AppError } from '@/common/errors/app-error';
import {
  resolveLoginClient,
  resolveRefreshClient,
} from '@/modules/auth/client-identity';

describe('client-identity', () => {
  const browserHeaders = {
    'sec-fetch-site': 'same-site',
    'sec-fetch-mode': 'cors',
    'sec-fetch-dest': 'empty',
  };

  describe('resolveLoginClient', () => {
    it('sin declaración usa el portal', () => {
      expect(resolveLoginClient({})).toBe('web');
      expect(resolveLoginClient(undefined)).toBe('web');
    });

    it('acepta la app móvil cuando no hay evidencia de navegador', () => {
      expect(resolveLoginClient({}, 'mobile')).toBe('mobile');
      expect(resolveLoginClient({ 'content-type': 'application/json' }, 'mobile')).toBe(
        'mobile',
      );
    });

    it('rechaza que un navegador pida la audiencia móvil', () => {
      let caught: unknown;
      try {
        resolveLoginClient(browserHeaders, 'mobile');
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(AppError);
      expect((caught as AppError).code).toBe('CLIENT_NOT_ALLOWED');
      expect((caught as AppError).getStatus()).toBe(400);
    });

    it('mantiene al navegador en el portal aunque declare web', () => {
      expect(resolveLoginClient(browserHeaders, 'web')).toBe('web');
      expect(resolveLoginClient(browserHeaders)).toBe('web');
    });
  });

  describe('resolveRefreshClient', () => {
    it('deriva el cliente del transporte, no de un campo autodeclarado', () => {
      expect(resolveRefreshClient(true)).toBe('mobile');
      expect(resolveRefreshClient(false)).toBe('web');
    });
  });
});
