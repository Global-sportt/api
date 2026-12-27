import {
  hashIdentifier,
  isRelativePath,
  safeEqual,
  sha256,
} from '@/common/utils/crypto.util';
import { EVIL_ORIGIN, PERSON_EMAIL, PERSON_EMAIL_UPPERCASE } from '../mocks/common-fixtures';


describe('crypto.util', () => {
  it('compara strings en tiempo constante', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });

  it('hashea identificadores con HMAC de forma determinista', () => {
    expect(hashIdentifier(PERSON_EMAIL_UPPERCASE, 'secreto')).toBe(
      hashIdentifier(PERSON_EMAIL, 'secreto'),
    );
    expect(hashIdentifier(PERSON_EMAIL, 'secreto')).not.toBe(
      hashIdentifier(PERSON_EMAIL, 'otro'),
    );
  });

  it('calcula sha256 estable', () => {
    expect(sha256('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('acepta solo rutas relativas seguras', () => {
    expect(isRelativePath('/auth/callback')).toBe(true);
    expect(isRelativePath('//evil.example')).toBe(false);
    expect(isRelativePath(EVIL_ORIGIN)).toBe(false);
    expect(isRelativePath('/ok\r\nLocation: evil')).toBe(false);
    expect(isRelativePath('/a\\b')).toBe(false);
  });
});
