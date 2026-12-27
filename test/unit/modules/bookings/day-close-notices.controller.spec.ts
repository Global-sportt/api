// El servicio arrastra el adaptador Prisma de Cerbos (ESM); la metadata de la
// ruta y la delegación no lo necesitan.
jest.mock('@cerbos/orm-prisma', () => ({ queryPlanToPrisma: jest.fn() }));

import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  AUTHORIZE_METADATA_KEY,
  type AuthorizeMetadata,
} from '@/common/authz/authorize.decorator';
import type { AuthenticatedPrincipal } from '@/common/types/express';
import {
  EstablishmentDayCloseNoticesController,
} from '@/modules/bookings/day-close-notices.controller';
import {
  ListDayCloseNoticesQueryDto,
} from '@/modules/bookings/dto/list-day-close-notices-query.dto';
import type {
  EstablishmentNoticesService,
} from '@/modules/bookings/establishment-notices.service';

const SUBJECT =
  EstablishmentDayCloseNoticesController.prototype as unknown as Record<
    string,
    (...args: unknown[]) => unknown
  >;

const user: AuthenticatedPrincipal = {
  userId: 'user-1',
  sessionId: 'session-1',
  client: 'web',
};

describe('EstablishmentDayCloseNoticesController', () => {
  it('declara GET con day:close', () => {
    expect(Reflect.getMetadata(PATH_METADATA, SUBJECT.list)).toBe('/');
    expect(Reflect.getMetadata(METHOD_METADATA, SUBJECT.list)).toBe(
      RequestMethod.GET,
    );
    expect(
      Reflect.getMetadata(AUTHORIZE_METADATA_KEY, SUBJECT.list),
    ).toEqual<AuthorizeMetadata>({
      resourceKind: 'day',
      action: 'close',
      permission: 'day:close',
    });
  });

  it('delega en EstablishmentNoticesService con actor, sede y límite', async () => {
    const listDayClosedForRecipient = jest
      .fn()
      .mockResolvedValue({ items: [] });
    const controller = new EstablishmentDayCloseNoticesController({
      listDayClosedForRecipient,
    } as unknown as EstablishmentNoticesService);
    const query: ListDayCloseNoticesQueryDto = { limit: 10 };

    await expect(
      controller.list(user, 'establishment-1', query),
    ).resolves.toEqual({ items: [] });
    expect(listDayClosedForRecipient).toHaveBeenCalledWith(
      'user-1',
      'establishment-1',
      10,
    );
  });
});

describe('ListDayCloseNoticesQueryDto', () => {
  async function errorsFor(payload: Record<string, unknown>) {
    const dto = plainToInstance(ListDayCloseNoticesQueryDto, payload);
    const errors = await validate(dto as object);
    return errors.map((error) => error.property);
  }

  it('acepta una query vacía y un límite válido', async () => {
    await expect(errorsFor({})).resolves.toEqual([]);

    const dto = plainToInstance(ListDayCloseNoticesQueryDto, { limit: '25' });
    await expect(validate(dto as object)).resolves.toEqual([]);
    expect(dto.limit).toBe(25);
  });

  it('rechaza un límite fuera de rango', async () => {
    const errors = await errorsFor({ limit: 101 });
    expect(errors).toEqual(['limit']);
  });
});
