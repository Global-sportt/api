import {
  persistReservedSession,
} from '@/modules/subscriptions/checkout-persistence';

/**
 * La escritura condicional de la sesión se repite una sola vez ante un fallo
 * transitorio conocido; cualquier otro error —o el segundo fallo— se propaga.
 */
describe('persistReservedSession', () => {
  it('devuelve el resultado de la primera escritura sin reintentar', async () => {
    const write = jest.fn().mockResolvedValue(true);

    await expect(persistReservedSession(write)).resolves.toBe(true);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it.each(['P1001', 'P1002', 'P1017', 'P2024', 'P2034', 'ECONNRESET', 'ETIMEDOUT'])(
    'reintenta una vez tras el fallo transitorio %s',
    async (code) => {
      const write = jest
        .fn()
        .mockRejectedValueOnce({ code })
        .mockResolvedValueOnce('ok');

      await expect(persistReservedSession(write)).resolves.toBe('ok');
      expect(write).toHaveBeenCalledTimes(2);
    },
  );

  it('propaga un error ajeno sin reintentar', async () => {
    const write = jest.fn().mockRejectedValue({ code: 'P2002' });

    await expect(persistReservedSession(write)).rejects.toMatchObject({
      code: 'P2002',
    });
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('propaga un valor sin código y un segundo fallo', async () => {
    await expect(persistReservedSession(() => Promise.reject(null))).rejects.toBeNull();
    await expect(
      persistReservedSession(() => Promise.reject(new Error('sin código'))),
    ).rejects.toThrow('sin código');

    const twice = jest
      .fn()
      .mockRejectedValueOnce({ code: 'ETIMEDOUT' })
      .mockRejectedValueOnce({ code: 'ETIMEDOUT' });
    await expect(persistReservedSession(twice)).rejects.toMatchObject({
      code: 'ETIMEDOUT',
    });
    expect(twice).toHaveBeenCalledTimes(2);
  });
});
