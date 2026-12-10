import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { EMAIL_IMAGE_CIDS } from './email-templates';

/** Archivo en disco para cada Content-ID que usan las plantillas. */
const FILES: Record<string, string> = {
  [EMAIL_IMAGE_CIDS.logo]: 'brand-logo.png',
  [EMAIL_IMAGE_CIDS.logoWhite]: 'brand-logo-white.png',
  [EMAIL_IMAGE_CIDS.social]: 'brand-social.png',
  [EMAIL_IMAGE_CIDS.info]: 'icon-info.png',
  [EMAIL_IMAGE_CIDS.shield]: 'icon-shield.png',
  [EMAIL_IMAGE_CIDS.ctaLock]: 'cta-lock.png',
  [EMAIL_IMAGE_CIDS.ctaCheck]: 'cta-check.png',
  [EMAIL_IMAGE_CIDS.heroVerification]: 'hero-verification.jpg',
  [EMAIL_IMAGE_CIDS.heroPasswordReset]: 'hero-password-reset.jpg',
};

export interface EmailInlineImage {
  cid: string;
  filename: string;
  content: Buffer;
}

const cache = new Map<string, Buffer>();

function readAsset(filename: string): Buffer {
  const cached = cache.get(filename);
  if (cached) return cached;

  const content = readFileSync(join(__dirname, 'assets', filename));
  cache.set(filename, content);
  return content;
}

/** Adjuntos inline para los Content-ID indicados, en orden estable. */
export function emailInlineImages(cids: readonly string[]): EmailInlineImage[] {
  return [...new Set(cids)]
    .filter((cid) => FILES[cid] !== undefined)
    .map((cid) => ({
      cid,
      filename: FILES[cid],
      content: readAsset(FILES[cid]),
    }));
}
