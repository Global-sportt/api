import {
  buildPublicMediaUrl,
  isOwnUserAvatarUrl,
  isStoredMediaUrl,
  MEDIA_URL_MAX_LENGTH,
  MEDIA_URL_PATTERN,
  normalizeMediaUrlInput,
  parseMediaBase,
} from '@/common/media/media-url';
import { CDN_BASE_URL, CDN_CREDENTIALS_MEDIA_URL, CDN_CREDENTIALS_URL, CDN_ESTABLISHMENT_IMAGE_URL, CDN_ESTABLISHMENT_PROFILE_URL, CDN_HTTPS_IMAGE_URL, CDN_HTTP_MEDIA_URL, CDN_IMAGE_URL, CDN_MEDIA_IMAGE_URL, CDN_MEDIA_URL, CDN_OTHER_PATH_URL, ESTABLISHMENT_ID, EVIL_CDN_URL, FOREIGN_IMAGE_URL, FOREIGN_MEDIA_URL, MEDIA_BASE_URL, OTHER_ESTABLISHMENT_ID } from '../mocks/common-fixtures';


const BASE = MEDIA_BASE_URL;

describe('media-url', () => {
  it('comparte la forma y el tope de las imágenes editables', () => {
    expect(MEDIA_URL_MAX_LENGTH).toBe(500);
    expect(MEDIA_URL_PATTERN.test(CDN_HTTPS_IMAGE_URL)).toBe(true);
    expect(MEDIA_URL_PATTERN.test('/static/space-covers/padel.jpg')).toBe(true);
    // `//host` es una URL de red, no un asset empaquetado.
    expect(MEDIA_URL_PATTERN.test('//cdn.example.com/a.jpg')).toBe(false);
    expect(MEDIA_URL_PATTERN.test(CDN_IMAGE_URL)).toBe(false);
    expect(MEDIA_URL_PATTERN.test('javascript:alert(1)')).toBe(false);
    expect(MEDIA_URL_PATTERN.test('/a.jpg con espacio')).toBe(false);
  });

  it('normaliza la entrada de una imagen: recorta y vacío es null', () => {
    expect(normalizeMediaUrlInput('  https://cdn.example.com/a.jpg ')).toBe(
      CDN_HTTPS_IMAGE_URL,
    );
    expect(normalizeMediaUrlInput('')).toBeNull();
    expect(normalizeMediaUrlInput('   ')).toBeNull();
    expect(normalizeMediaUrlInput(null)).toBeNull();
  });

  it('normaliza la base https y descarta credenciales o http', () => {
    expect(parseMediaBase(BASE)).toBe(CDN_MEDIA_URL);
    expect(parseMediaBase(CDN_BASE_URL)).toBeNull();
    expect(parseMediaBase(CDN_CREDENTIALS_URL)).toBeNull();
    expect(parseMediaBase('  ')).toBeNull();
    expect(parseMediaBase('no es una url')).toBeNull();
  });

  it('acepta sólo URLs del dominio y del prefijo configurados', () => {
    expect(
      isStoredMediaUrl(CDN_MEDIA_IMAGE_URL, BASE),
    ).toBe(true);
    // Mismo host, fuera del prefijo: no es del dominio de imágenes.
    expect(isStoredMediaUrl(CDN_OTHER_PATH_URL, BASE)).toBe(
      false,
    );
    // Host que sólo empieza igual: no debe colarse.
    expect(
      isStoredMediaUrl(EVIL_CDN_URL, BASE),
    ).toBe(false);
    expect(isStoredMediaUrl(FOREIGN_MEDIA_URL, BASE)).toBe(
      false,
    );
    expect(isStoredMediaUrl(CDN_HTTP_MEDIA_URL, BASE)).toBe(
      false,
    );
    expect(isStoredMediaUrl(CDN_CREDENTIALS_MEDIA_URL, BASE)).toBe(
      false,
    );
    expect(isStoredMediaUrl('', BASE)).toBe(false);
  });

  it('acepta assets empaquetados y cualquier https sin almacenamiento configurado', () => {
    expect(isStoredMediaUrl('/static/space-covers/padel.jpg', BASE)).toBe(true);
    expect(isStoredMediaUrl('//cdn.example.com/media/b.jpg', BASE)).toBe(false);
    expect(isStoredMediaUrl(FOREIGN_IMAGE_URL, null)).toBe(true);
    expect(isStoredMediaUrl('javascript:alert(1)', null)).toBe(false);
  });

  it('sólo acepta como avatar la ruta del propio usuario', () => {
    const own = ESTABLISHMENT_ID;
    const other = OTHER_ESTABLISHMENT_ID;

    expect(
      isOwnUserAvatarUrl(
        `https://cdn.example.com/media/users/${own}/avatar/a.png`,
        BASE,
        own,
      ),
    ).toBe(true);
    expect(
      isOwnUserAvatarUrl(
        `https://cdn.example.com/media/users/${other}/avatar/a.png`,
        BASE,
        own,
      ),
    ).toBe(false);
    // Fuera de `users/<id>/avatar` la función no opina.
    expect(
      isOwnUserAvatarUrl(
        CDN_ESTABLISHMENT_PROFILE_URL,
        BASE,
        own,
      ),
    ).toBe(true);
    expect(isOwnUserAvatarUrl('/static/avatars/default.png', BASE, own)).toBe(
      true,
    );
    // Sin almacenamiento configurado no hay base contra la que comparar.
    expect(
      isOwnUserAvatarUrl(
        `https://otro.example.com/users/${other}/avatar/a.png`,
        null,
        own,
      ),
    ).toBe(true);
  });

  it('construye la URL pública sin dobles barras', () => {
    expect(buildPublicMediaUrl(BASE, '/establishments/e1/a.jpg')).toBe(
      CDN_ESTABLISHMENT_IMAGE_URL,
    );
    expect(() => buildPublicMediaUrl(CDN_BASE_URL, 'a.jpg')).toThrow(
      /https/,
    );
  });
});
