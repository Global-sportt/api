import {
  buildPublicMediaUrl,
  isOwnUserAvatarUrl,
  isStoredMediaUrl,
  MEDIA_URL_MAX_LENGTH,
  MEDIA_URL_PATTERN,
  normalizeMediaUrlInput,
  parseMediaBase,
} from '@/common/media/media-url';

const BASE = 'https://cdn.example.com/media/';

describe('media-url', () => {
  it('comparte la forma y el tope de las imágenes editables', () => {
    expect(MEDIA_URL_MAX_LENGTH).toBe(500);
    expect(MEDIA_URL_PATTERN.test('https://cdn.example.com/a.jpg')).toBe(true);
    expect(MEDIA_URL_PATTERN.test('/static/space-covers/padel.jpg')).toBe(true);
    // `//host` es una URL de red, no un asset empaquetado.
    expect(MEDIA_URL_PATTERN.test('//cdn.example.com/a.jpg')).toBe(false);
    expect(MEDIA_URL_PATTERN.test('http://cdn.example.com/a.jpg')).toBe(false);
    expect(MEDIA_URL_PATTERN.test('javascript:alert(1)')).toBe(false);
    expect(MEDIA_URL_PATTERN.test('/a.jpg con espacio')).toBe(false);
  });

  it('normaliza la entrada de una imagen: recorta y vacío es null', () => {
    expect(normalizeMediaUrlInput('  https://cdn.example.com/a.jpg ')).toBe(
      'https://cdn.example.com/a.jpg',
    );
    expect(normalizeMediaUrlInput('')).toBeNull();
    expect(normalizeMediaUrlInput('   ')).toBeNull();
    expect(normalizeMediaUrlInput(null)).toBeNull();
  });

  it('normaliza la base https y descarta credenciales o http', () => {
    expect(parseMediaBase(BASE)).toBe('https://cdn.example.com/media');
    expect(parseMediaBase('http://cdn.example.com')).toBeNull();
    expect(parseMediaBase('https://user:pass@cdn.example.com')).toBeNull();
    expect(parseMediaBase('  ')).toBeNull();
    expect(parseMediaBase('no es una url')).toBeNull();
  });

  it('acepta sólo URLs del dominio y del prefijo configurados', () => {
    expect(
      isStoredMediaUrl('https://cdn.example.com/media/a/b.jpg', BASE),
    ).toBe(true);
    // Mismo host, fuera del prefijo: no es del dominio de imágenes.
    expect(isStoredMediaUrl('https://cdn.example.com/otros/b.jpg', BASE)).toBe(
      false,
    );
    // Host que sólo empieza igual: no debe colarse.
    expect(
      isStoredMediaUrl('https://cdn.example.com.evil.test/media/b.jpg', BASE),
    ).toBe(false);
    expect(isStoredMediaUrl('https://otro.example.com/media/b.jpg', BASE)).toBe(
      false,
    );
    expect(isStoredMediaUrl('http://cdn.example.com/media/b.jpg', BASE)).toBe(
      false,
    );
    expect(isStoredMediaUrl('https://u:p@cdn.example.com/media/b.jpg', BASE)).toBe(
      false,
    );
    expect(isStoredMediaUrl('', BASE)).toBe(false);
  });

  it('acepta assets empaquetados y cualquier https sin almacenamiento configurado', () => {
    expect(isStoredMediaUrl('/static/space-covers/padel.jpg', BASE)).toBe(true);
    expect(isStoredMediaUrl('//cdn.example.com/media/b.jpg', BASE)).toBe(false);
    expect(isStoredMediaUrl('https://otro.example.com/b.jpg', null)).toBe(true);
    expect(isStoredMediaUrl('javascript:alert(1)', null)).toBe(false);
  });

  it('sólo acepta como avatar la ruta del propio usuario', () => {
    const own = '11111111-1111-4111-8111-111111111111';
    const other = '22222222-2222-4222-8222-222222222222';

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
        'https://cdn.example.com/media/establishments/e1/profile/a.png',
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
      'https://cdn.example.com/media/establishments/e1/a.jpg',
    );
    expect(() => buildPublicMediaUrl('http://cdn.example.com', 'a.jpg')).toThrow(
      /https/,
    );
  });
});
