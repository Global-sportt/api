import * as argon2 from 'argon2';
import { PasswordService } from '@/modules/auth/services/password.service';
import { CAMILA_EMAIL, PERSON_EMAIL } from '../mocks/auth-fixtures';


describe('PasswordService', () => {
  const service = new PasswordService();

  beforeAll(async () => {
    await service.onModuleInit();
  });

  it('hashea con Argon2id y verifica la contraseña correcta', async () => {
    const hash = await service.hash('frase-segura-2026');
    expect(hash).toContain('$argon2id$');
    await expect(service.verify(hash, 'frase-segura-2026')).resolves.toBe(true);
  });

  it('preserva exactamente los caracteres especiales al hashear y verificar', async () => {
    const exact = 'Cl@ve-ñandú#2026!€';
    const hash = await service.hash(exact);

    await expect(service.verify(hash, exact)).resolves.toBe(true);
    // Otra normalización Unicode (NFD) es otra contraseña: no se canonicaliza.
    await expect(service.verify(hash, exact.normalize('NFD'))).resolves.toBe(
      false,
    );
    const decomposedHash = await service.hash(exact.normalize('NFD'));
    await expect(service.verify(decomposedHash, exact)).resolves.toBe(false);
    await expect(service.verify(hash, 'Cl@ve-ñandu#2026!€')).resolves.toBe(false);
  });

  it('sigue aceptando hashes antiguos creados con normalización NFKC', async () => {
    const original = 'Clave-ﬁ-2026-segura';
    const legacyHash = await argon2.hash(original.normalize('NFKC'), {
      type: argon2.argon2id,
    });

    await expect(service.verify(legacyHash, original)).resolves.toBe(true);
    await expect(
      service.verify(legacyHash, original.normalize('NFKC')),
    ).resolves.toBe(true);
    const rawSeed = await argon2.hash(original, { type: argon2.argon2id });
    await expect(service.verify(rawSeed, original)).resolves.toBe(true);
    await expect(
      service.verify(rawSeed, original.normalize('NFKC')),
    ).resolves.toBe(false);
    const normalized = await service.hash(original.normalize('NFKC'));
    await expect(service.verify(normalized, original)).resolves.toBe(false);
    // El hash nuevo ya no normaliza: un carácter distinto no coincide.
    const fresh = await service.hash(original);
    await expect(service.verify(fresh, 'Clave-fi-2026-segura')).resolves.toBe(
      false,
    );
  });

  it('evalúa la política sobre la contraseña exacta, no sobre su forma NFKC', () => {
    // `ﬁ` se expande a "fi" con NFKC: 8 caracteres reales no pueden pasar por 13.
    expect(() => service.assertPolicy('ﬁ'.repeat(5) + 'abc')).toThrow(
      'política de seguridad',
    );
    expect(() => service.assertPolicy('Cl@ve-ñandú#2026!€')).not.toThrow();
  });

  it('rechaza la contraseña incorrecta y los hashes corruptos', async () => {
    const hash = await service.hash('frase-segura-2026');
    await expect(service.verify(hash, 'otra-frase-2026')).resolves.toBe(false);
    await expect(service.verify('no-es-un-hash', 'x')).resolves.toBe(false);
  });

  it('rechaza contraseñas débiles o que contienen el correo', () => {
    expect(() =>
      service.assertPolicy('password1234', { email: PERSON_EMAIL }),
    ).toThrow('política de seguridad');

    expect(() =>
      service.assertPolicy('mi-correo-camila-2026', {
        email: CAMILA_EMAIL,
      }),
    ).toThrow('política de seguridad');

    expect(() =>
      service.assertPolicy('frase-segura-2026', {
        email: CAMILA_EMAIL,
      }),
    ).not.toThrow();
  });

  it('usa un dummy hash para igualar el costo de usuarios inexistentes', async () => {
    await expect(service.verifyDummy('cualquier-cosa')).resolves.toBe(false);
  });
});
