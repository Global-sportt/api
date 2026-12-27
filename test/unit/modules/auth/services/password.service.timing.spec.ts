jest.mock('argon2', () => ({
  argon2id: 2,
  hash: jest.fn().mockResolvedValue('$argon2id$fake'),
  verify: jest.fn().mockResolvedValue(false),
}));

import * as argon2 from 'argon2';
import { PasswordService } from '@/modules/auth/services/password.service';

describe('PasswordService · trabajo constante al verificar', () => {
  const verify = argon2.verify as jest.Mock;
  let service: PasswordService;

  beforeEach(async () => {
    verify.mockClear();
    service = new PasswordService();
    await service.onModuleInit();
  });

  it.each([
    ['moderna', 'exact$$argon2id$moderno', '$argon2id$moderno'],
    ['histórica', '$argon2id$legacy', '$argon2id$legacy'],
    ['inexistente', null, '$argon2id$fake'],
  ])('verifica los argumentos para la cuenta %s', async (_, hash, encoded) => {
    const check = (password: string) =>
      hash ? service.verify(hash, password) : service.verifyDummy(password);
    await expect(check('frase-segura-2026')).resolves.toBe(false);
    expect(verify.mock.calls).toEqual([[encoded, 'frase-segura-2026']]);

    verify.mockClear();
    await expect(check('Clave-ﬁ-2026-segura')).resolves.toBe(false);
    expect(verify.mock.calls).toEqual([
      [encoded, 'Clave-ﬁ-2026-segura'],
      [encoded, 'Clave-fi-2026-segura'],
    ]);
  });

  it('no acepta la variante normalizada de un hash moderno', async () => {
    verify.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await expect(service.verify('exact$$argon2id$moderno', 'Clave-ﬁ-2026-segura')).resolves.toBe(false);
    expect(verify).toHaveBeenCalledTimes(2);
  });

  it('no omite la segunda llamada tras un acierto literal', async () => {
    verify.mockResolvedValueOnce(true);
    await expect(service.verify('$argon2id$legacy', 'Clave-ﬁ-2026-segura')).resolves.toBe(true);
    expect(verify).toHaveBeenCalledTimes(2);
  });

  it('rechaza excepciones sin filtrar el error ni omitir el segundo intento', async () => {
    verify.mockRejectedValueOnce(new Error('hash inválido')).mockRejectedValueOnce(new Error('error'));
    await expect(service.verify('exact$inválido', 'Clave-ﬁ-2026-segura')).resolves.toBe(false);
    expect(verify.mock.calls).toEqual([
      ['inválido', 'Clave-ﬁ-2026-segura'],
      ['inválido', 'Clave-fi-2026-segura'],
    ]);
  });
});
