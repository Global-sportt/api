import type { PrismaService } from '@/prisma/prisma.service';
import { bookingTransaction } from '@/modules/bookings/booking-transaction';

describe('bookingTransaction', () => {
  function buildPrisma() {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ set_config: '2s' }]),
    };
    const prisma = {
      $transaction: jest.fn(
        async (callback: (client: typeof tx) => unknown) => callback(tx),
      ),
    };
    return { prisma, tx };
  }

  it('acota la espera de bloqueo y ejecuta el trabajo dentro de la transacción', async () => {
    const { prisma, tx } = buildPrisma();

    const result = await bookingTransaction(
      prisma as unknown as PrismaService,
      async () => 'listo',
    );

    expect(result).toBe('listo');
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    const [sql] = tx.$queryRaw.mock.calls[0] as [TemplateStringsArray];
    expect(String(sql)).toContain("set_config('lock_timeout', '2s', true)");
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      timeout: 30_000,
    });
  });

  it('traduce un lock_timeout (55P03) en un 409 BOOKING_BUSY controlado', async () => {
    const { prisma } = buildPrisma();
    prisma.$transaction.mockRejectedValueOnce({
      code: 'P2010',
      meta: { code: '55P03' },
    });

    await expect(
      bookingTransaction(
        prisma as unknown as PrismaService,
        async () => 'listo',
      ),
    ).rejects.toMatchObject({ code: 'BOOKING_BUSY', status: 409 });
  });

  it('traduce el 55P03 lanzado por una consulta del trabajo', async () => {
    const { prisma } = buildPrisma();

    await expect(
      bookingTransaction(prisma as unknown as PrismaService, async () => {
        throw { code: '55P03' };
      }),
    ).rejects.toMatchObject({ code: 'BOOKING_BUSY', status: 409 });
  });

  it('propaga intactos los demás errores', async () => {
    const { prisma } = buildPrisma();
    const failure = new Error('sin conexión');

    await expect(
      bookingTransaction(prisma as unknown as PrismaService, async () => {
        throw failure;
      }),
    ).rejects.toBe(failure);
  });
});
