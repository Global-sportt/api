import {
  buildPublicMediaUrl,
  isStoredMediaUrl,
  parseMediaBase,
} from './media-url';

const BASE = 'https://cdn.example.com/media/';

describe('media-url', () => {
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

  it('construye la URL pública sin dobles barras', () => {
    expect(buildPublicMediaUrl(BASE, '/establishments/e1/a.jpg')).toBe(
      'https://cdn.example.com/media/establishments/e1/a.jpg',
    );
    expect(() => buildPublicMediaUrl('http://cdn.example.com', 'a.jpg')).toThrow(
      /https/,
    );
  });
});
