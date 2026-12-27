// `BookingNoticesService` pulls in the ESM-only Cerbos Prisma adapter; the
// route metadata and delegation tests do not need it.
jest.mock('@cerbos/orm-prisma', () => ({ queryPlanToPrisma: jest.fn() }));

import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { BookingNoticeStatus } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  AUTHORIZE_METADATA_KEY,
  type AuthorizeMetadata,
} from '@/common/authz/authorize.decorator';
import type { AuthenticatedPrincipal } from '@/common/types/express';
import {
  EstablishmentBookingNoticesController,
} from '@/modules/bookings/booking-notices.controller';
import type {
  BookingNoticesService,
} from '@/modules/bookings/booking-notices.service';
import {
  ListBookingNoticesQueryDto,
} from '@/modules/bookings/dto/list-booking-notices-query.dto';

const SUBJECT = EstablishmentBookingNoticesController.prototype as unknown as Record<
  string,
  (...args: unknown[]) => unknown
>;

const user: AuthenticatedPrincipal = {
  userId: 'user-1',
  sessionId: 'session-1',
  client: 'web',
};

describe('EstablishmentBookingNoticesController', () => {
  it('declara GET con booking:read', () => {
    expect(Reflect.getMetadata(PATH_METADATA, SUBJECT.list)).toBe('/');
    expect(Reflect.getMetadata(METHOD_METADATA, SUBJECT.list)).toBe(
      RequestMethod.GET,
    );
    expect(
      Reflect.getMetadata(AUTHORIZE_METADATA_KEY, SUBJECT.list),
    ).toEqual<AuthorizeMetadata>({
      resourceKind: 'booking',
      action: 'read',
      permission: 'booking:read',
    });
  });

  it('delega en BookingNoticesService.listForRecipient con actor, sede y query', async () => {
    const listForRecipient = jest.fn().mockResolvedValue([]);
    const controller = new EstablishmentBookingNoticesController({
      listForRecipient,
    } as unknown as BookingNoticesService);
    const query: ListBookingNoticesQueryDto = { limit: 10 };

    await expect(
      controller.list(user, 'establishment-1', query),
    ).resolves.toEqual([]);
    expect(listForRecipient).toHaveBeenCalledWith(
      'user-1',
      'establishment-1',
      query,
    );
  });
});

describe('ListBookingNoticesQueryDto', () => {
  async function errorsFor(payload: Record<string, unknown>) {
    const dto = plainToInstance(ListBookingNoticesQueryDto, payload);
    const errors = await validate(dto as object);
    return errors.map((error) => error.property);
  }

  it('acepta una query vacía', async () => {
    await expect(errorsFor({})).resolves.toEqual([]);
  });

  it('acepta un estado y un límite válidos', async () => {
    const dto = plainToInstance(ListBookingNoticesQueryDto, {
      status: BookingNoticeStatus.delivered,
      limit: '25',
    });
    await expect(validate(dto as object)).resolves.toEqual([]);
    expect(dto.status).toBe(BookingNoticeStatus.delivered);
    expect(dto.limit).toBe(25);
  });

  it('rechaza un estado desconocido y un límite fuera de rango', async () => {
    const errors = await errorsFor({ status: 'archived', limit: 101 });
    expect(errors).toEqual(
      expect.arrayContaining(['status', 'limit']),
    );
  });
});
