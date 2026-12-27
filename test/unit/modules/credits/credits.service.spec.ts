import {
  BookingStatus,
  CardPaymentStatus,
  CreditStatus,
  PaymentMethod,
} from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import type { PrismaService } from '@/prisma/prisma.service';
import { CreditsService } from '@/modules/credits/credits.service';
import { ACTOR_ID, BOOKING_ID, COURT_NAME, CREDIT_ID, CURRENCY, DEBTOR_DISPLAY_NAME, DEBTOR_EMAIL, DEBTOR_FIRST_NAME, DEBTOR_ID, DEBTOR_LAST_NAME, DEBTOR_NATIONAL_ID, ESTABLISHMENT_ID, OTHER_CREDIT_ID, OTHER_ESTABLISHMENT_ID, TIMEZONE } from './mocks/credit-fixtures';



/** 2026-12-10T15:00Z is 10:00 in Bogotá. */
const NOW = new Date('2026-12-10T15:00:00.000Z');
const CREATED_AT = new Date('2026-12-02T18:30:00.000Z');

interface PrismaMock {
  establishment: { findUnique: jest.Mock };
  booking: { findFirst: jest.Mock };
  bookingPayment: { findFirst: jest.Mock };
  bookingCredit: {
    findUnique: jest.Mock;
    findFirst: jest.Mock;
    findMany: jest.Mock;
    create: jest.Mock;
    update: jest.Mock;
  };
  creditPayment: { create: jest.Mock };
  $queryRaw: jest.Mock;
  $transaction: jest.Mock;
}

function creditRow(overrides: Record<string, unknown> = {}) {
  return {
    id: CREDIT_ID,
    establishmentId: ESTABLISHMENT_ID,
    bookingId: BOOKING_ID,
    debtorUserId: DEBTOR_ID,
    debtorName: DEBTOR_DISPLAY_NAME,
    debtorNationalId: DEBTOR_NATIONAL_ID,
    spaceId: 'space-1',
    spaceName: COURT_NAME,
    bookingPublicCode: 'BK-0001',
    startsAt: new Date('2026-12-10T15:00:00.000Z'),
    endsAt: new Date('2026-12-10T16:00:00.000Z'),
    totalMinor: 100_000n,
    paidMinor: 0n,
    currency: CURRENCY,
    status: CreditStatus.open,
    closedAt: null,
    createdAt: CREATED_AT,
    ...overrides,
  };
}

function bookingRow(overrides: Record<string, unknown> = {}) {
  return {
    id: BOOKING_ID,
    publicCode: 'BK-0001',
    status: BookingStatus.confirmed,
    totalMinor: 100_000n,
    currency: CURRENCY,
    startsAt: new Date('2026-12-10T15:00:00.000Z'),
    endsAt: new Date('2026-12-10T16:00:00.000Z'),
    spaceId: 'space-1',
    space: { name: COURT_NAME },
    playerId: DEBTOR_ID,
    player: {
      email: DEBTOR_EMAIL,
      profile: {
        displayName: DEBTOR_DISPLAY_NAME,
        firstName: DEBTOR_FIRST_NAME,
        lastName: DEBTOR_LAST_NAME,
        nationalId: DEBTOR_NATIONAL_ID,
      },
    },
    ...overrides,
  };
}

function detailRow(overrides: Record<string, unknown> = {}) {
  return { ...creditRow(), payments: [], ...overrides };
}

function buildPrisma(): PrismaMock {
  const prisma: PrismaMock = {
    establishment: { findUnique: jest.fn() },
    booking: { findFirst: jest.fn() },
    bookingPayment: { findFirst: jest.fn().mockResolvedValue(null) },
    bookingCredit: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    creditPayment: { create: jest.fn() },
    $queryRaw: jest.fn(),
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation(
    (callback: (tx: PrismaMock) => Promise<unknown>) => callback(prisma),
  );
  return prisma;
}

/** SQL de la llamada `$queryRaw` número `index` (0 = SELECT bloqueado, 1 = UPDATE). */
function rawSqlAt(prisma: PrismaMock, index: number): string {
  return ((prisma.$queryRaw.mock.calls[index]?.[0] ?? []) as string[]).join('?');
}

async function expectAppError(
  promise: Promise<unknown>,
  status: number,
  code: string,
): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.getStatus()).toBe(status);
    expect(appError.code).toBe(code);
    return appError;
  }
  throw new Error(`Se esperaba AppError ${status} ${code}`);
}

describe('CreditsService', () => {
  let prisma: PrismaMock;
  let service: CreditsService;

  beforeEach(() => {
    prisma = buildPrisma();
    service = new CreditsService(prisma as unknown as PrismaService);
  });

  describe('create', () => {
    it('congela deudor, cancha, horario y valor de la reserva', async () => {
      prisma.booking.findFirst.mockResolvedValue(bookingRow());
      prisma.bookingCredit.findUnique.mockResolvedValue(null);
      prisma.bookingCredit.create.mockImplementation(
        ({ data }: { data: Record<string, unknown> }) =>
          Promise.resolve(creditRow({ ...data, id: CREDIT_ID, paidMinor: 0n })),
      );

      const result = await service.create(ESTABLISHMENT_ID, {
        bookingId: BOOKING_ID,
      });

      expect(prisma.booking.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: BOOKING_ID, establishmentId: ESTABLISHMENT_ID },
        }),
      );
      expect(prisma.bookingCredit.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            establishmentId: ESTABLISHMENT_ID,
            bookingId: BOOKING_ID,
            debtorUserId: DEBTOR_ID,
            debtorName: DEBTOR_DISPLAY_NAME,
            debtorNationalId: DEBTOR_NATIONAL_ID,
            spaceName: COURT_NAME,
            bookingPublicCode: 'BK-0001',
            totalMinor: 100_000n,
            currency: CURRENCY,
          }),
        }),
      );
      expect(result).toMatchObject({
        id: CREDIT_ID,
        totalMinor: '100000',
        paidMinor: '0',
        balanceMinor: '100000',
        status: CreditStatus.open,
        payments: [],
      });
      expect(result.debtor.nationalId).toBe(DEBTOR_NATIONAL_ID);
    });

    it('responde 404 si la reserva no existe en la sede', async () => {
      prisma.booking.findFirst.mockResolvedValue(null);

      await expectAppError(
        service.create(OTHER_ESTABLISHMENT_ID, { bookingId: BOOKING_ID }),
        404,
        'BOOKING_NOT_FOUND',
      );
      expect(prisma.bookingCredit.create).not.toHaveBeenCalled();
    });

    it('rechaza una reserva pendiente de pago', async () => {
      prisma.booking.findFirst.mockResolvedValue(
        bookingRow({ status: BookingStatus.pending_payment }),
      );

      await expectAppError(
        service.create(ESTABLISHMENT_ID, { bookingId: BOOKING_ID }),
        409,
        'BOOKING_NOT_CREDITABLE',
      );
      expect(prisma.bookingCredit.create).not.toHaveBeenCalled();
    });

    it('rechaza una reserva ya acreditada', async () => {
      prisma.booking.findFirst.mockResolvedValue(bookingRow());
      prisma.bookingCredit.findUnique.mockResolvedValue({ id: CREDIT_ID });

      await expectAppError(
        service.create(ESTABLISHMENT_ID, { bookingId: BOOKING_ID }),
        409,
        'CREDIT_ALREADY_EXISTS',
      );
    });

    it('rechaza abrir saldo sobre una reserva ya cobrada con tarjeta', async () => {
      prisma.booking.findFirst.mockResolvedValue(bookingRow());
      prisma.bookingPayment.findFirst.mockResolvedValue({ id: 'card-payment-1' });

      const error = await expectAppError(
        service.create(ESTABLISHMENT_ID, { bookingId: BOOKING_ID }),
        409,
        'BOOKING_NOT_CREDITABLE',
      );

      expect(error.details).toEqual({ reason: 'CARD_PAYMENT_ALREADY_PAID' });
      expect(prisma.bookingPayment.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            bookingId: BOOKING_ID,
            establishmentId: ESTABLISHMENT_ID,
            status: CardPaymentStatus.paid,
          },
        }),
      );
      expect(prisma.bookingCredit.create).not.toHaveBeenCalled();
    });

    it('traduce la carrera de la clave única a 409', async () => {
      prisma.booking.findFirst.mockResolvedValue(bookingRow());
      prisma.bookingCredit.findUnique.mockResolvedValue(null);
      prisma.bookingCredit.create.mockRejectedValue({ code: 'P2002' });

      await expectAppError(
        service.create(ESTABLISHMENT_ID, { bookingId: BOOKING_ID }),
        409,
        'CREDIT_ALREADY_EXISTS',
      );
    });
  });

  describe('list', () => {
    it('combina cédula, estado y rango local de creación', async () => {
      prisma.establishment.findUnique.mockResolvedValue({
        timezone: TIMEZONE,
      });
      prisma.bookingCredit.findMany.mockResolvedValue([creditRow()]);

      const result = await service.list(ESTABLISHMENT_ID, {
        nationalId: ' 1020304050 ',
        status: CreditStatus.open,
        from: '2026-12-01',
        to: '2026-12-10',
        limit: 10,
      });

      const args = prisma.bookingCredit.findMany.mock.calls[0][0] as {
        where: { AND: Array<Record<string, unknown>> };
        take: number;
      };
      expect(args.take).toBe(11);
      expect(args.where.AND).toEqual(
        expect.arrayContaining([
          { establishmentId: ESTABLISHMENT_ID },
          { debtorNationalId: DEBTOR_NATIONAL_ID },
          { status: CreditStatus.open },
          {
            createdAt: {
              gte: new Date('2026-12-01T05:00:00.000Z'),
              lt: new Date('2026-12-11T05:00:00.000Z'),
            },
          },
        ]),
      );
      expect(result.items).toHaveLength(1);
      expect(result.items[0].balanceMinor).toBe('100000');
      expect(result.hasMore).toBe(false);
      expect(result.nextCursor).toBeNull();
    });

    it('devuelve cursor cuando hay más filas', async () => {
      prisma.establishment.findUnique.mockResolvedValue({
        timezone: TIMEZONE,
      });
      prisma.bookingCredit.findMany.mockResolvedValue([
        creditRow(),
        creditRow({ id: OTHER_CREDIT_ID }),
      ]);

      const result = await service.list(ESTABLISHMENT_ID, { limit: 1 });

      expect(result.hasMore).toBe(true);
      expect(result.nextCursor).not.toBeNull();
      expect(result.items).toHaveLength(1);
    });

    it('rechaza un rango invertido', async () => {
      prisma.establishment.findUnique.mockResolvedValue({
        timezone: TIMEZONE,
      });

      await expectAppError(
        service.list(ESTABLISHMENT_ID, { from: '2026-12-10', to: '2026-12-01' }),
        400,
        'VALIDATION_ERROR',
      );
      expect(prisma.bookingCredit.findMany).not.toHaveBeenCalled();
    });
  });

  describe('getDetail', () => {
    it('responde 404 para un crédito de otra sede', async () => {
      prisma.bookingCredit.findFirst.mockResolvedValue(null);

      await expectAppError(
        service.getDetail(OTHER_ESTABLISHMENT_ID, CREDIT_ID),
        404,
        'CREDIT_NOT_FOUND',
      );
      expect(prisma.bookingCredit.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: CREDIT_ID, establishmentId: OTHER_ESTABLISHMENT_ID },
        }),
      );
    });

    it('incluye el historial de abonos más reciente primero', async () => {
      prisma.bookingCredit.findFirst.mockResolvedValue(
        detailRow({
          paidMinor: 40_000n,
          status: CreditStatus.open,
          payments: [
            {
              id: 'p2',
              amountMinor: 30_000n,
              paymentMethod: PaymentMethod.transfer,
              paidAt: new Date('2026-12-09T15:00:00.000Z'),
              note: null,
              createdByUserId: ACTOR_ID,
              createdAt: new Date('2026-12-09T15:00:00.000Z'),
            },
            {
              id: 'p1',
              amountMinor: 10_000n,
              paymentMethod: PaymentMethod.cash,
              paidAt: new Date('2026-12-08T15:00:00.000Z'),
              note: 'Abono inicial',
              createdByUserId: ACTOR_ID,
              createdAt: new Date('2026-12-08T15:00:00.000Z'),
            },
          ],
        }),
      );

      const result = await service.getDetail(ESTABLISHMENT_ID, CREDIT_ID);

      expect(result.payments.map((payment) => payment.id)).toEqual(['p2', 'p1']);
      expect(result.payments[0]).toMatchObject({
        amountMinor: '30000',
        paymentMethod: PaymentMethod.transfer,
      });
    });

    it('conserva el abono cuando el autor ya no existe', async () => {
      // La FK del autor es SET NULL: borrar la cuenta no puede borrar el
      // historial de abonos del crédito.
      prisma.bookingCredit.findFirst.mockResolvedValue(
        detailRow({
          paidMinor: 10_000n,
          payments: [
            {
              id: 'p1',
              amountMinor: 10_000n,
              paymentMethod: PaymentMethod.cash,
              paidAt: new Date('2026-12-08T15:00:00.000Z'),
              note: null,
              createdByUserId: null,
              createdAt: new Date('2026-12-08T15:00:00.000Z'),
            },
          ],
        }),
      );

      const result = await service.getDetail(ESTABLISHMENT_ID, CREDIT_ID);

      expect(result.payments).toHaveLength(1);
      expect(result.payments[0].createdByUserId).toBeNull();
      expect(result.payments[0].amountMinor).toBe('10000');
    });
  });

  describe('recordPayment', () => {
    it('registra un abono parcial y mantiene el crédito abierto', async () => {
      prisma.$queryRaw.mockResolvedValue([
        {
          id: CREDIT_ID,
          total_minor: 100_000n,
          paid_minor: 0n,
          status: 'open',
        },
      ]);
      prisma.creditPayment.create.mockResolvedValue({ id: 'payment-1' });
      prisma.bookingCredit.findFirst.mockResolvedValue(
        detailRow({ paidMinor: 30_000n }),
      );

      const result = await service.recordPayment(
        ESTABLISHMENT_ID,
        CREDIT_ID,
        ACTOR_ID,
        { amountMinor: 30_000, paymentMethod: PaymentMethod.cash },
        NOW,
      );

      expect(prisma.creditPayment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            creditId: CREDIT_ID,
            establishmentId: ESTABLISHMENT_ID,
            amountMinor: 30_000n,
            createdByUserId: ACTOR_ID,
          }),
        }),
      );
      // El abono parcial no cierra: el CASE deja `status` en `open` y
      // `closed_at` en NULL.
      expect(rawSqlAt(prisma, 1)).toContain('UPDATE "booking_credits"');
      expect(rawSqlAt(prisma, 1)).toContain("ELSE 'open'::\"CreditStatus\"");
      expect(rawSqlAt(prisma, 1)).toContain('ELSE NULL');
      expect(result.paidMinor).toBe('30000');
    });

    it('cierra el crédito cuando el abono iguala el saldo', async () => {
      prisma.$queryRaw.mockResolvedValue([
        {
          id: CREDIT_ID,
          total_minor: 100_000n,
          paid_minor: 40_000n,
          status: 'open',
        },
      ]);
      prisma.creditPayment.create.mockResolvedValue({ id: 'payment-1' });
      prisma.bookingCredit.findFirst.mockResolvedValue(
        detailRow({
          paidMinor: 100_000n,
          status: CreditStatus.paid,
          closedAt: NOW,
        }),
      );

      const result = await service.recordPayment(
        ESTABLISHMENT_ID,
        CREDIT_ID,
        ACTOR_ID,
        { amountMinor: 60_000, paymentMethod: PaymentMethod.transfer },
        NOW,
      );

      const update = rawSqlAt(prisma, 1);
      expect(update).toContain("THEN 'paid'::\"CreditStatus\"");
      expect(update).toContain('"closed_at"');
      // La fila del abono y el cierre llevan el actor y el instante del abono.
      const updateArgs = prisma.$queryRaw.mock.calls[1];
      expect(updateArgs).toContain(60_000n);
      expect(updateArgs).toContain(NOW);
      expect(updateArgs).toContain(ACTOR_ID);
      expect(result.status).toBe(CreditStatus.paid);
    });

    it('aplica el límite de saldo en el UPDATE, no solo en el cálculo previo', async () => {
      prisma.$queryRaw.mockResolvedValue([
        {
          id: CREDIT_ID,
          total_minor: 100_000n,
          paid_minor: 60_000n,
          status: 'open',
        },
      ]);
      prisma.creditPayment.create.mockResolvedValue({ id: 'payment-1' });
      prisma.bookingCredit.findFirst.mockResolvedValue(detailRow());

      await service.recordPayment(
        ESTABLISHMENT_ID,
        CREDIT_ID,
        ACTOR_ID,
        { amountMinor: 10_000, paymentMethod: PaymentMethod.cash },
        NOW,
      );

      const update = rawSqlAt(prisma, 1);
      expect(update).toContain('"paid_minor" +');
      expect(update).toContain('<= "total_minor"');
      expect(update).toContain(`"establishment_id" =`);
    });

    it('responde 409 si el UPDATE no afecta la fila (saldo cambiado)', async () => {
      prisma.$queryRaw
        .mockResolvedValueOnce([
          {
            id: CREDIT_ID,
            total_minor: 100_000n,
            paid_minor: 60_000n,
            status: 'open',
          },
        ])
        .mockResolvedValueOnce([]);

      await expectAppError(
        service.recordPayment(
          ESTABLISHMENT_ID,
          CREDIT_ID,
          ACTOR_ID,
          { amountMinor: 40_000, paymentMethod: PaymentMethod.cash },
          NOW,
        ),
        409,
        'CREDIT_PAYMENT_EXCEEDS_BALANCE',
      );
    });

    it('lee el detalle dentro de la misma transacción del abono', async () => {
      prisma.$queryRaw.mockResolvedValue([
        {
          id: CREDIT_ID,
          total_minor: 100_000n,
          paid_minor: 0n,
          status: 'open',
        },
      ]);
      prisma.creditPayment.create.mockResolvedValue({ id: 'payment-1' });
      prisma.bookingCredit.findFirst.mockResolvedValue(detailRow({ paidMinor: 1n }));

      let readsInsideTransaction = -1;
      prisma.$transaction.mockImplementation(
        async (callback: (tx: PrismaMock) => Promise<unknown>) => {
          const result = await callback(prisma);
          readsInsideTransaction = prisma.bookingCredit.findFirst.mock.calls.length;
          return result;
        },
      );

      await service.recordPayment(
        ESTABLISHMENT_ID,
        CREDIT_ID,
        ACTOR_ID,
        { amountMinor: 1, paymentMethod: PaymentMethod.cash },
        NOW,
      );

      // La lectura del detalle ocurrió antes de que la transacción terminara y
      // no hubo una segunda lectura fuera de ella.
      expect(readsInsideTransaction).toBe(1);
      expect(prisma.bookingCredit.findFirst).toHaveBeenCalledTimes(1);
    });

    it('bloquea la fila antes de calcular el saldo', async () => {
      prisma.$queryRaw.mockResolvedValue([
        {
          id: CREDIT_ID,
          total_minor: 100_000n,
          paid_minor: 0n,
          status: 'open',
        },
      ]);
      prisma.creditPayment.create.mockResolvedValue({ id: 'payment-1' });
      prisma.bookingCredit.update.mockResolvedValue({ id: CREDIT_ID });
      prisma.bookingCredit.findFirst.mockResolvedValue(detailRow());

      await service.recordPayment(
        ESTABLISHMENT_ID,
        CREDIT_ID,
        ACTOR_ID,
        { amountMinor: 1, paymentMethod: PaymentMethod.cash },
        NOW,
      );

      const sql = (prisma.$queryRaw.mock.calls[0][0] as string[]).join('?');
      expect(sql).toContain('FROM booking_credits');
      expect(sql).toContain('FOR UPDATE');
    });

    it('rechaza un abono que supera el saldo', async () => {
      prisma.$queryRaw.mockResolvedValue([
        {
          id: CREDIT_ID,
          total_minor: 100_000n,
          paid_minor: 60_000n,
          status: 'open',
        },
      ]);

      const error = await expectAppError(
        service.recordPayment(
          ESTABLISHMENT_ID,
          CREDIT_ID,
          ACTOR_ID,
          { amountMinor: 40_001, paymentMethod: PaymentMethod.cash },
          NOW,
        ),
        409,
        'CREDIT_PAYMENT_EXCEEDS_BALANCE',
      );

      expect(error.details).toEqual({
        balanceMinor: '40000',
        amountMinor: '40001',
      });
      expect(prisma.creditPayment.create).not.toHaveBeenCalled();
      // Solo se leyó la fila bloqueada: no hubo UPDATE.
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    });

    it('serializa dos abonos: el segundo no puede superar el saldo restante', async () => {
      prisma.$queryRaw
        .mockResolvedValueOnce([
          {
            id: CREDIT_ID,
            total_minor: 100_000n,
            paid_minor: 0n,
            status: 'open',
          },
        ])
        // UPDATE del primer abono: una fila afectada.
        .mockResolvedValueOnce([{ id: CREDIT_ID }])
        // Segundo abono: el saldo restante ya es 40.000.
        .mockResolvedValueOnce([
          {
            id: CREDIT_ID,
            total_minor: 100_000n,
            paid_minor: 60_000n,
            status: 'open',
          },
        ]);
      prisma.creditPayment.create.mockResolvedValue({ id: 'payment-1' });
      prisma.bookingCredit.findFirst.mockResolvedValue(detailRow());

      await service.recordPayment(
        ESTABLISHMENT_ID,
        CREDIT_ID,
        ACTOR_ID,
        { amountMinor: 60_000, paymentMethod: PaymentMethod.cash },
        NOW,
      );

      await expectAppError(
        service.recordPayment(
          ESTABLISHMENT_ID,
          CREDIT_ID,
          ACTOR_ID,
          { amountMinor: 60_000, paymentMethod: PaymentMethod.cash },
          NOW,
        ),
        409,
        'CREDIT_PAYMENT_EXCEEDS_BALANCE',
      );
      expect(prisma.creditPayment.create).toHaveBeenCalledTimes(1);
    });

    it('rechaza abonos sobre un crédito ya pagado', async () => {
      prisma.$queryRaw.mockResolvedValue([
        {
          id: CREDIT_ID,
          total_minor: 100_000n,
          paid_minor: 100_000n,
          status: 'paid',
        },
      ]);

      await expectAppError(
        service.recordPayment(
          ESTABLISHMENT_ID,
          CREDIT_ID,
          ACTOR_ID,
          { amountMinor: 1, paymentMethod: PaymentMethod.cash },
          NOW,
        ),
        409,
        'CREDIT_ALREADY_PAID',
      );
      expect(prisma.creditPayment.create).not.toHaveBeenCalled();
    });

    it('responde 404 si la fila bloqueada no existe en la sede', async () => {
      prisma.$queryRaw.mockResolvedValue([]);

      await expectAppError(
        service.recordPayment(
          OTHER_ESTABLISHMENT_ID,
          CREDIT_ID,
          ACTOR_ID,
          { amountMinor: 1, paymentMethod: PaymentMethod.cash },
          NOW,
        ),
        404,
        'CREDIT_NOT_FOUND',
      );
      expect(prisma.creditPayment.create).not.toHaveBeenCalled();
    });
  });

  describe('export', () => {
    it('exporta todos los filtros sin limit ni cursor a un XLSX real', async () => {
      prisma.establishment.findUnique.mockResolvedValue({
        timezone: TIMEZONE,
      });
      prisma.bookingCredit.findMany.mockResolvedValue([
        creditRow({
          debtorName: '=HYPERLINK("http://evil.example")',
          debtorNationalId: '00123',
        }),
      ]);

      const result = await service.export(
        ESTABLISHMENT_ID,
        {
          nationalId: '00123',
          from: '2026-12-01',
          to: '2026-12-10',
          limit: 1,
          cursor: 'ignorado',
        },
        NOW,
      );

      const args = prisma.bookingCredit.findMany.mock.calls[0][0] as {
        take?: number;
        where: { AND: Array<Record<string, unknown>> };
      };
      expect(args.take).toBeUndefined();
      expect(JSON.stringify(args.where)).not.toContain(
        OTHER_CREDIT_ID,
      );
      expect(args.where.AND).toEqual(
        expect.arrayContaining([
          { debtorNationalId: '00123' },
          {
            createdAt: {
              gte: new Date('2026-12-01T05:00:00.000Z'),
              lt: new Date('2026-12-11T05:00:00.000Z'),
            },
          },
        ]),
      );
      expect(result.filename).toBe('creditos-2026-12-10.xlsx');
      expect(result.content.subarray(0, 2).toString('utf8')).toBe('PK');
      expect(result.content.length).toBeGreaterThan(500);
    });
  });
});
