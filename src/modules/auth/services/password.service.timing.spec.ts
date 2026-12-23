jest.mock('argon2', () => ({
  argon2id: 2,
  hash: jest.fn().mockResolvedValue('$argon2id$fake'),
  verify: jest.fn().mockResolvedValue(false),
}));

import * as argon2 from 'argon2';
import { PasswordService } from './password.service';

describe('PasswordService · trabajo constante al verificar', () => {
  const verify = argon2.verify as jest.Mock;
  let service: PasswordService;

  beforeEach(async () => {
    verify.mockClear();
    service = new PasswordService();
    await service.onModuleInit();
  });

  it('hace dos verificaciones Argon2 con hashes modernos aunque el fallo sea inmediato', async () => {
    await expect(
      service.verify('exact$$argon2id$moderno', 'Clave-fi-2026-segura'),
    ).resolves.toBe(false);
    expect(verify).toHaveBeenCalledTimes(2);
  });

  it('hace dos verificaciones Argon2 con hashes históricos, cambie o no NFKC', async () => {
    await expect(
      service.verify('$argon2id$legacy', 'Clave-ﬁ-2026-segura'),
    ).resolves.toBe(false);
    expect(verify).toHaveBeenCalledTimes(2);

    verify.mockClear();
    await expect(
      service.verify('$argon2id$legacy', 'frase-segura-2026'),
    ).resolves.toBe(false);
    expect(verify).toHaveBeenCalledTimes(2);
  });

  it('hace dos verificaciones Argon2 para usuarios inexistentes (verifyDummy)', async () => {
    await expect(service.verifyDummy('Clave-ﬁ-2026-segura')).resolves.toBe(
      false,
    );
    expect(verify).toHaveBeenCalledTimes(2);
  });
});
