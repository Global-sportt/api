import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { BookingStatus, PaymentMethod } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  AUTHORIZE_METADATA_KEY,
  type AuthorizeMetadata,
} from '@/common/authz/authorize.decorator';
import {
  ListPaymentsQueryDto,
} from '@/modules/payments/dto/list-payments-query.dto';
import {
  PaymentsPeriodQueryDto,
} from '@/modules/payments/dto/payments-period-query.dto';
import { PaymentsController } from '@/modules/payments/payments.controller';
import type { PaymentsService } from '@/modules/payments/payments.service';

const SUBJECT = PaymentsController.prototype as unknown as Record<
  string,
  (...args: unknown[]) => unknown
>;

const ESTABLISHMENT_ID = '0b8f6a2e-4c1d-4e2f-9a3b-5c6d7e8f9a0b';
const SPACE_ID = '7c9e2a10-3b4d-4f6a-8e1c-2d3f4a5b6c7d';

describe('PaymentsController', () => {
  it('declara el prefijo de la sede', () => {
    expect(Reflect.getMetadata(PATH_METADATA, PaymentsController)).toBe(
      'establishments/:establishmentId/payments',
    );
  });

  it('declara GET /recaudo con report:read', () => {
    expect(Reflect.getMetadata(PATH_METADATA, SUBJECT.recaudo)).toBe('recaudo');
    expect(Reflect.getMetadata(METHOD_METADATA, SUBJECT.recaudo)).toBe(
      RequestMethod.GET,
    );
    expect(
      Reflect.getMetadata(AUTHORIZE_METADATA_KEY, SUBJECT.recaudo),
    ).toEqual<AuthorizeMetadata>({
      resourceKind: 'report',
      action: 'read',
      permission: 'report:read',
    });
  });

  it('declara GET /summary con report:read', () => {
    expect(Reflect.getMetadata(PATH_METADATA, SUBJECT.summary)).toBe('summary');
    expect(Reflect.getMetadata(METHOD_METADATA, SUBJECT.summary)).toBe(
      RequestMethod.GET,
    );
    expect(
      Reflect.getMetadata(AUTHORIZE_METADATA_KEY, SUBJECT.summary),
    ).toEqual<AuthorizeMetadata>({
      resourceKind: 'report',
      action: 'read',
      permission: 'report:read',
    });
  });

  it('declara GET / con report:read', () => {
    expect(Reflect.getMetadata(PATH_METADATA, SUBJECT.list)).toBe('/');
    expect(Reflect.getMetadata(METHOD_METADATA, SUBJECT.list)).toBe(
      RequestMethod.GET,
    );
    expect(
      Reflect.getMetadata(AUTHORIZE_METADATA_KEY, SUBJECT.list),
    ).toEqual<AuthorizeMetadata>({
      resourceKind: 'report',
      action: 'read',
      permission: 'report:read',
    });
  });

  it('delega el resumen en PaymentsService.summary con la sede y la query', async () => {
    const summary = jest.fn().mockResolvedValue({ totalBookings: 0 });
    const controller = new PaymentsController({
      summary,
    } as unknown as PaymentsService);
    const query: PaymentsPeriodQueryDto = { from: '2026-11-01' };

    await expect(
      controller.summary(ESTABLISHMENT_ID, query),
    ).resolves.toEqual({ totalBookings: 0 });
    expect(summary).toHaveBeenCalledWith(ESTABLISHMENT_ID, query);
  });

  it('delega recaudo en PaymentsService.recaudo con la sede y la query', async () => {
    const recaudo = jest.fn().mockResolvedValue({ movements: [] });
    const controller = new PaymentsController({
      recaudo,
    } as unknown as PaymentsService);
    const query: ListPaymentsQueryDto = {
      paymentMethod: PaymentMethod.cash,
    };

    await expect(controller.recaudo(ESTABLISHMENT_ID, query)).resolves.toEqual({
      movements: [],
    });
    expect(recaudo).toHaveBeenCalledWith(ESTABLISHMENT_ID, query);
  });

  it('delega el listado en PaymentsService.list con la sede y la query', async () => {
    const list = jest.fn().mockResolvedValue([]);
    const controller = new PaymentsController({
      list,
    } as unknown as PaymentsService);
    const query: ListPaymentsQueryDto = {
      status: BookingStatus.confirmed,
      paymentMethod: PaymentMethod.cash,
    };

    await expect(controller.list(ESTABLISHMENT_ID, query)).resolves.toEqual([]);
    expect(list).toHaveBeenCalledWith(ESTABLISHMENT_ID, query);
  });
});

describe('PaymentsPeriodQueryDto', () => {
  async function errorsFor(payload: Record<string, unknown>) {
    const dto = plainToInstance(PaymentsPeriodQueryDto, payload);
    const errors = await validate(dto as object);
    return errors.map((error) => error.property);
  }

  it('acepta una query vacía', async () => {
    await expect(errorsFor({})).resolves.toEqual([]);
  });

  it('acepta un rango bien formado', async () => {
    await expect(
      errorsFor({ from: '2026-11-01', to: '2026-11-30' }),
    ).resolves.toEqual([]);
  });

  it('rechaza fechas con formato distinto a YYYY-MM-DD', async () => {
    await expect(
      errorsFor({ from: '2026-11-1', to: '30/11/2026' }),
    ).resolves.toEqual(expect.arrayContaining(['from', 'to']));
  });
});

describe('ListPaymentsQueryDto', () => {
  async function errorsFor(payload: Record<string, unknown>) {
    const dto = plainToInstance(ListPaymentsQueryDto, payload);
    const errors = await validate(dto as object);
    return errors.map((error) => error.property);
  }

  it('acepta los filtros válidos', async () => {
    const dto = plainToInstance(ListPaymentsQueryDto, {
      from: '2026-11-01',
      to: '2026-11-30',
      status: BookingStatus.cancelled,
      paymentMethod: PaymentMethod.transfer,
      spaceId: SPACE_ID,
    });

    await expect(validate(dto as object)).resolves.toEqual([]);
    expect(dto.status).toBe(BookingStatus.cancelled);
    expect(dto.paymentMethod).toBe(PaymentMethod.transfer);
    expect(dto.spaceId).toBe(SPACE_ID);
  });

  it('rechaza un estado y un método desconocidos', async () => {
    await expect(
      errorsFor({ status: 'refunded', paymentMethod: 'bitcoin' }),
    ).resolves.toEqual(expect.arrayContaining(['status', 'paymentMethod']));
  });

  it('rechaza una cancha que no es UUID', async () => {
    await expect(errorsFor({ spaceId: 'cancha-1' })).resolves.toEqual([
      'spaceId',
    ]);
  });
});
