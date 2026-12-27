import type { AppConfigService } from '@/config/app-config.service';
import { shouldExposeDevAuthTokens } from '@/modules/auth/auth-dev-tokens';

describe('shouldExposeDevAuthTokens', () => {
  it('solo expone tokens fuera de producción con flag activo', () => {
    const config = {
      env: { AUTH_DEV_EXPOSE_TOKENS: true },
      isProduction: false,
    } as unknown as AppConfigService;
    expect(shouldExposeDevAuthTokens(config)).toBe(true);

    const prod = {
      env: { AUTH_DEV_EXPOSE_TOKENS: true },
      isProduction: true,
    } as unknown as AppConfigService;
    expect(shouldExposeDevAuthTokens(prod)).toBe(false);
  });
});