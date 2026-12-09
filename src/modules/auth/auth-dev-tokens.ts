import type { AppConfigService } from '@/config/app-config.service';

export function shouldExposeDevAuthTokens(config: AppConfigService): boolean {
  return config.env.AUTH_DEV_EXPOSE_TOKENS && !config.isProduction;
}