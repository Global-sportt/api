// `EstablishmentsService` pulls in the ESM-only Cerbos Prisma adapter; the
// route metadata, delegation and DTO tests do not need it.
jest.mock('@cerbos/orm-prisma', () => ({ queryPlanToPrisma: jest.fn() }));

import 'reflect-metadata';
import { GeocodingStatus } from '@prisma/client';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  AUTHORIZE_METADATA_KEY,
  type AuthorizeMetadata,
} from '@/common/authz/authorize.decorator';
import { AppError } from '@/common/errors/app-error';
import type { AuthenticatedPrincipal } from '@/common/types/express';
import {
  AdminEstablishmentsController,
  EstablishmentsController,
} from './establishments.controller';
import type { EstablishmentLocationService } from './establishment-location.service';
import { CreateEstablishmentDto } from './dto/create-establishment.dto';
import { EstablishmentResponseDto } from './dto/establishment-response.dto';
import { UpdateEstablishmentDto } from './dto/update-establishment.dto';
import { UpdateTransferKeyDto } from './dto/update-transfer-key.dto';
import type { EstablishmentsService } from './establishments.service';

const SUBJECT = EstablishmentsController.prototype as unknown as Record<
  string,
  (...args: unknown[]) => unknown
>;

const user: AuthenticatedPrincipal = {
  userId: 'user-1',
  sessionId: 'session-1',
  client: 'web',
};

describe('EstablishmentsController transfer key rotation', () => {
  it('declara PUT :id/transfer-key con establishment:transfer-key', () => {
    expect(Reflect.getMetadata(PATH_METADATA, SUBJECT.rotateTransferKey)).toBe(
      ':id/transfer-key',
    );
    expect(
      Reflect.getMetadata(METHOD_METADATA, SUBJECT.rotateTransferKey),
    ).toBe(RequestMethod.PUT);
    expect(
      Reflect.getMetadata(AUTHORIZE_METADATA_KEY, SUBJECT.rotateTransferKey),
    ).toEqual<AuthorizeMetadata>({
      resourceKind: 'establishment',
      action: 'transfer-key',
      permission: 'establishment:transfer-key',
    });
  });

  it('delega en EstablishmentsService.rotateTransferKey con actor, sede y llave', async () => {
    const rotateTransferKey = jest.fn().mockResolvedValue({ id: 'e1' });
    const controller = new EstablishmentsController(
      {
        rotateTransferKey,
      } as unknown as EstablishmentsService,
      {} as unknown as EstablishmentLocationService,
    );
    const dto: UpdateTransferKeyDto = { transferKey: 'nueva-llave' };

    await expect(
      controller.rotateTransferKey('establishment-1', user, dto),
    ).resolves.toEqual({ id: 'e1' });
    expect(rotateTransferKey).toHaveBeenCalledWith(
      'user-1',
      'establishment-1',
      'nueva-llave',
    );
  });

  it('acepta limpiar la llave con null o cadena vacía', async () => {
    await expect(
      validate(plainToInstance(UpdateTransferKeyDto, { transferKey: null }) as object),
    ).resolves.toEqual([]);
    await expect(
      validate(plainToInstance(UpdateTransferKeyDto, { transferKey: '' }) as object),
    ).resolves.toEqual([]);
  });

  it('rechaza una llave de más de 120 caracteres o que no sea texto', async () => {
    const tooLong = plainToInstance(UpdateTransferKeyDto, {
      transferKey: 'x'.repeat(121),
    });
    const notString = plainToInstance(UpdateTransferKeyDto, {
      transferKey: { nested: true },
    });

    const [longErrors, typeErrors] = await Promise.all([
      validate(tooLong as object),
      validate(notString as object),
    ]);
    expect(longErrors.map((error) => error.property)).toEqual(['transferKey']);
    expect(typeErrors.map((error) => error.property)).toEqual(['transferKey']);
  });
});

describe('establishment DTOs with the transfer key and notice fields', () => {
  it('mantiene los campos nuevos en el contrato de creación y respuesta', () => {
    expect(new CreateEstablishmentDto()).toBeInstanceOf(CreateEstablishmentDto);
    expect(new UpdateEstablishmentDto()).toBeInstanceOf(
      UpdateEstablishmentDto,
    );
    expect(new EstablishmentResponseDto()).toBeInstanceOf(
      EstablishmentResponseDto,
    );
  });

  it('acepta notifyOwnerOnBooking booleano y rechaza otro tipo', async () => {
    await expect(
      validate(
        plainToInstance(UpdateEstablishmentDto, {
          notifyOwnerOnBooking: true,
        }) as object,
      ),
    ).resolves.toEqual([]);

    const errors = await validate(
      plainToInstance(UpdateEstablishmentDto, {
        notifyOwnerOnBooking: 'si',
      }) as object,
    );
    expect(errors.map((error) => error.property)).toEqual([
      'notifyOwnerOnBooking',
    ]);
  });
});

describe('establishment location enrichment after the write', () => {
  const confirmedUpdate = {
    id: 'e1',
    name: 'Sede',
    address: 'Calle 1',
    // Coordinates of the previous address still in the row after the update.
    latitude: 4.6533,
    longitude: -74.0836,
    geocodingStatus: GeocodingStatus.ok,
  };

  it('devuelve la edición confirmada sin coordenadas si el enriquecimiento falla', async () => {
    const update = jest.fn().mockResolvedValue(confirmedUpdate);
    const trySync = jest.fn().mockResolvedValue(null);
    const controller = new EstablishmentsController(
      { update } as unknown as EstablishmentsService,
      { trySync } as unknown as EstablishmentLocationService,
    );

    await expect(
      controller.update('e1', user, {} as UpdateEstablishmentDto),
    ).resolves.toEqual({
      ...confirmedUpdate,
      latitude: null,
      longitude: null,
      geocodingStatus: GeocodingStatus.pending,
    });
    expect(trySync).toHaveBeenCalledWith('e1');
  });

  it('propaga el error de la edición principal y no intenta enriquecer', async () => {
    const failure = new AppError(
      404,
      'ESTABLISHMENT_NOT_FOUND',
      'El establecimiento no existe.',
    );
    const update = jest.fn().mockRejectedValue(failure);
    const trySync = jest.fn();
    const controller = new EstablishmentsController(
      { update } as unknown as EstablishmentsService,
      { trySync } as unknown as EstablishmentLocationService,
    );

    await expect(
      controller.update('e1', user, {} as UpdateEstablishmentDto),
    ).rejects.toBe(failure);
    expect(trySync).not.toHaveBeenCalled();
  });

  it('traslada el alta al enriquecimiento tolerante a fallos', async () => {
    const created = { id: 'e1', name: 'Sede', city: 'Bogotá' };
    const create = jest.fn().mockResolvedValue(created);
    const trySync = jest.fn().mockResolvedValue(null);
    const controller = new AdminEstablishmentsController(
      { create } as unknown as EstablishmentsService,
      { trySync } as unknown as EstablishmentLocationService,
    );

    await expect(
      controller.create(user, {} as CreateEstablishmentDto),
    ).resolves.toEqual({
      ...created,
      latitude: null,
      longitude: null,
      geocodingStatus: GeocodingStatus.pending,
    });
  });
});
