import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { CardPaymentStatus } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  AUTHORIZE_METADATA_KEY,
  type AuthorizeMetadata,
} from '@/common/authz/authorize.decorator';
import { IS_PUBLIC_KEY } from '@/common/decorators/public.decorator';
import type { AuthenticatedPrincipal } from '@/common/types/express';
import type {
  CardPaymentConfirmationsService,
} from '@/modules/card-payments/card-payment-confirmations.service';
import {
  EstablishmentCardPaymentsController,
  MyCardPaymentsController,
} from '@/modules/card-payments/card-payments.controller';
import type {
  CardPaymentsService,
} from '@/modules/card-payments/card-payments.service';
import {
  DavipayWebhookController,
} from '@/modules/card-payments/davipay-webhook.controller';
import {
  CreateCardPaymentDto,
} from '@/modules/card-payments/dto/create-card-payment.dto';
import {
  CreateSettlementDto,
} from '@/modules/card-payments/dto/create-settlement.dto';
import {
  ListCardPaymentsQueryDto,
} from '@/modules/card-payments/dto/list-card-payments-query.dto';
import {
  MarkSettlementPaidDto,
} from '@/modules/card-payments/dto/mark-settlement-paid.dto';

const ESTABLISHMENT_ID = '0b8f6a2e-4c1d-4e2f-9a3b-5c6d7e8f9a0b';
const BOOKING_ID = '7c9e2a10-3b4d-4f6a-8e1c-2d3f4a5b6c7d';
const SETTLEMENT_ID = '2a3b4c5d-6e7f-4a8b-9c0d-1e2f3a4b5c6d';
const USER_ID = '9d1c3b2a-5e4f-4a6b-8c7d-1e2f3a4b5c6d';

const ME = MyCardPaymentsController.prototype as unknown as Record<
  string,
  (...args: unknown[]) => unknown
>;
const TENANT = EstablishmentCardPaymentsController.prototype as unknown as Record<
  string,
  (...args: unknown[]) => unknown
>;
const WEBHOOK = DavipayWebhookController.prototype as unknown as Record<
  string,
  (...args: unknown[]) => unknown
>;

const user = { userId: USER_ID } as AuthenticatedPrincipal;

function authorize(handler: object): AuthorizeMetadata | undefined {
  return Reflect.getMetadata(AUTHORIZE_METADATA_KEY, handler);
}

describe('MyCardPaymentsController', () => {
  it('declara POST /me/bookings/:id/card-payment con booking:read', () => {
    expect(Reflect.getMetadata(PATH_METADATA, MyCardPaymentsController)).toBe(
      'me/bookings',
    );
    expect(Reflect.getMetadata(PATH_METADATA, ME.start)).toBe(':id/card-payment');
    expect(Reflect.getMetadata(METHOD_METADATA, ME.start)).toBe(
      RequestMethod.POST,
    );
    expect(authorize(ME.start)).toEqual<AuthorizeMetadata>({
      resourceKind: 'booking',
      action: 'read',
      permission: 'booking:read',
    });
  });

  it('delega el inicio en el servicio con el jugador del token', async () => {
    const start = jest.fn().mockResolvedValue({ reference: 'cp_1' });
    const controller = new MyCardPaymentsController({
      startForPlayer: start,
    } as unknown as CardPaymentsService);

    await expect(
      controller.start(user, BOOKING_ID, { cardOrigin: 'national' }),
    ).resolves.toEqual({ reference: 'cp_1' });
    expect(start).toHaveBeenCalledWith(USER_ID, BOOKING_ID, {
      cardOrigin: 'national',
    });
  });
});

describe('EstablishmentCardPaymentsController', () => {
  it('declara el cobro del staff con booking:manage', () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, EstablishmentCardPaymentsController),
    ).toBe('establishments/:establishmentId');
    expect(Reflect.getMetadata(PATH_METADATA, TENANT.start)).toBe(
      'bookings/:bookingId/card-payment',
    );
    expect(authorize(TENANT.start)).toEqual<AuthorizeMetadata>({
      resourceKind: 'booking',
      action: 'manage',
      permission: 'booking:manage',
    });
  });

  it('declara los endpoints del libro y la liquidación', () => {
    expect(Reflect.getMetadata(PATH_METADATA, TENANT.list)).toBe(
      'card-payments',
    );
    expect(authorize(TENANT.list)).toEqual<AuthorizeMetadata>({
      resourceKind: 'payment',
      action: 'read',
      permission: 'payment:read',
    });
    expect(Reflect.getMetadata(METHOD_METADATA, TENANT.list)).toBe(
      RequestMethod.GET,
    );
    expect(Reflect.getMetadata(PATH_METADATA, TENANT.listSettlements)).toBe(
      'settlements',
    );
    expect(authorize(TENANT.listSettlements)?.permission).toBe('payment:read');
    expect(Reflect.getMetadata(METHOD_METADATA, TENANT.createSettlement)).toBe(
      RequestMethod.POST,
    );
    expect(authorize(TENANT.createSettlement)).toEqual<AuthorizeMetadata>({
      resourceKind: 'payment',
      action: 'settle',
      permission: 'payment:settle',
    });
    expect(
      Reflect.getMetadata(PATH_METADATA, TENANT.markSettlementPaid),
    ).toBe('settlements/:settlementId');
    expect(Reflect.getMetadata(METHOD_METADATA, TENANT.markSettlementPaid)).toBe(
      RequestMethod.PATCH,
    );
  });

  it('delega cada operación en el servicio con la sede del path', async () => {
    const payments = {
      startForTenant: jest.fn().mockResolvedValue({ reference: 'cp_1' }),
      list: jest.fn().mockResolvedValue({ entries: [], totals: {} }),
      listSettlements: jest.fn().mockResolvedValue([]),
      createSettlement: jest.fn().mockResolvedValue({ id: SETTLEMENT_ID }),
      markSettlementPaid: jest.fn().mockResolvedValue({ id: SETTLEMENT_ID }),
    };
    const controller = new EstablishmentCardPaymentsController(
      payments as unknown as CardPaymentsService,
    );
    const query: ListCardPaymentsQueryDto = {
      status: CardPaymentStatus.paid,
    };

    await controller.start(user, ESTABLISHMENT_ID, BOOKING_ID, {});
    await controller.list(ESTABLISHMENT_ID, query);
    await controller.listSettlements(ESTABLISHMENT_ID);
    await controller.createSettlement(user, ESTABLISHMENT_ID, {});
    await controller.markSettlementPaid(user, ESTABLISHMENT_ID, SETTLEMENT_ID, {
      reference: 'TRF-1',
    });

    expect(payments.startForTenant).toHaveBeenCalledWith(
      USER_ID,
      ESTABLISHMENT_ID,
      BOOKING_ID,
      {},
    );
    expect(payments.list).toHaveBeenCalledWith(ESTABLISHMENT_ID, query);
    expect(payments.listSettlements).toHaveBeenCalledWith(ESTABLISHMENT_ID);
    expect(payments.createSettlement).toHaveBeenCalledWith(
      USER_ID,
      ESTABLISHMENT_ID,
      {},
    );
    expect(payments.markSettlementPaid).toHaveBeenCalledWith(
      USER_ID,
      ESTABLISHMENT_ID,
      SETTLEMENT_ID,
      { reference: 'TRF-1' },
    );
  });
});

describe('DavipayWebhookController', () => {
  it('publica POST y GET sin JWT', () => {
    expect(Reflect.getMetadata(PATH_METADATA, DavipayWebhookController)).toBe(
      'webhooks/davipay',
    );
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, WEBHOOK.confirmPost)).toBe(true);
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, WEBHOOK.confirmGet)).toBe(true);
    expect(Reflect.getMetadata(METHOD_METADATA, WEBHOOK.confirmPost)).toBe(
      RequestMethod.POST,
    );
    expect(Reflect.getMetadata(METHOD_METADATA, WEBHOOK.confirmGet)).toBe(
      RequestMethod.GET,
    );
  });

  it('delega body y query en la confirmación que programa recordatorios', async () => {
    const confirm = jest.fn().mockResolvedValue({ reference: 'cp_1' });
    const controller = new DavipayWebhookController({
      confirm,
    } as unknown as CardPaymentConfirmationsService);
    const payload = { x_ref_payco: '1' };

    await controller.confirmPost(payload);
    await controller.confirmGet(payload);

    expect(confirm).toHaveBeenNthCalledWith(1, payload);
    expect(confirm).toHaveBeenNthCalledWith(2, payload);
  });
});

async function errorsFor<T extends object>(
  type: new () => T,
  payload: Record<string, unknown>,
): Promise<string[]> {
  const dto = plainToInstance(type, payload);
  const errors = await validate(dto as object);
  return errors.map((error) => error.property);
}

describe('DTOs de pago con tarjeta', () => {
  it('acepta un origen nacional o internacional y rechaza otro', async () => {
    await expect(
      errorsFor(CreateCardPaymentDto, { cardOrigin: 'national' }),
    ).resolves.toEqual([]);
    await expect(
      errorsFor(CreateCardPaymentDto, { cardOrigin: 'international' }),
    ).resolves.toEqual([]);
    await expect(
      errorsFor(CreateCardPaymentDto, { cardOrigin: 'otra' }),
    ).resolves.toEqual(['cardOrigin']);
  });

  it('valida la lista opcional de pagos de una liquidación', async () => {
    await expect(errorsFor(CreateSettlementDto, {})).resolves.toEqual([]);
    await expect(
      errorsFor(CreateSettlementDto, { paymentIds: [SETTLEMENT_ID] }),
    ).resolves.toEqual([]);
    await expect(
      errorsFor(CreateSettlementDto, { paymentIds: ['no-es-uuid'] }),
    ).resolves.toEqual(['paymentIds']);
  });

  it('valida los filtros del libro', async () => {
    await expect(errorsFor(ListCardPaymentsQueryDto, {})).resolves.toEqual([]);
    await expect(
      errorsFor(ListCardPaymentsQueryDto, {
        status: CardPaymentStatus.paid,
        settlement: 'pending',
      }),
    ).resolves.toEqual([]);
    await expect(
      errorsFor(ListCardPaymentsQueryDto, {
        status: 'refunded',
        settlement: 'otra',
      }),
    ).resolves.toEqual(expect.arrayContaining(['status', 'settlement']));
  });

  it('exige una referencia bancaria de 3 a 120 caracteres', async () => {
    await expect(
      errorsFor(MarkSettlementPaidDto, { reference: 'TRF-2026-000123' }),
    ).resolves.toEqual([]);
    await expect(errorsFor(MarkSettlementPaidDto, {})).resolves.toEqual([
      'reference',
    ]);
    await expect(
      errorsFor(MarkSettlementPaidDto, { reference: 'ab' }),
    ).resolves.toEqual(['reference']);
  });

  it('acepta una fecha ISO y rechaza una inválida', async () => {
    await expect(
      errorsFor(MarkSettlementPaidDto, {
        reference: 'TRF-1',
        paidAt: '2026-12-01T15:00:00.000Z',
      }),
    ).resolves.toEqual([]);
    await expect(
      errorsFor(MarkSettlementPaidDto, {
        reference: 'TRF-1',
        paidAt: '01/12/2026',
      }),
    ).resolves.toEqual(['paidAt']);
  });
});
