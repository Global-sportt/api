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
  MyEstablishmentsController,
} from '@/modules/establishments/establishments.controller';
import type {
  EstablishmentLocationService,
} from '@/modules/establishments/establishment-location.service';
import {
  CreateEstablishmentDto,
} from '@/modules/establishments/dto/create-establishment.dto';
import {
  EstablishmentResponseDto,
} from '@/modules/establishments/dto/establishment-response.dto';
import {
  UpdateEstablishmentDto,
} from '@/modules/establishments/dto/update-establishment.dto';
import {
  UpdateTransferKeyDto,
} from '@/modules/establishments/dto/update-transfer-key.dto';
import type {
  EstablishmentsService,
} from '@/modules/establishments/establishments.service';
import {
  ACTOR_USER_ID,
  ADDRESS,
  CITY,
  CLIENT_LATITUDE,
  CLIENT_LONGITUDE,
  CLIENT_WEB,
  ESTABLISHMENT_ID,
  NOT_A_BOOLEAN,
  NOT_A_STRING_PAYLOAD,
  OVER_LONG_TRANSFER_KEY,
  REQUEST_ID,
  ROTATED_TRANSFER_KEY,
  SECOND_SESSION_ID,
  SESSION_ID,
  SLUG,
  VENUE_LATITUDE,
  VENUE_LONGITUDE,
  VENUE_NAME,
} from './mocks/establishment-fixtures';
import {
  MY_VENUE_BODY,
} from './mocks/establishment-service-fixtures';


const SUBJECT = EstablishmentsController.prototype as unknown as Record<
  string,
  (...args: unknown[]) => unknown
>;

const user: AuthenticatedPrincipal = {
  userId: ACTOR_USER_ID,
  sessionId: SESSION_ID,
  client: CLIENT_WEB,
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
    const rotateTransferKey = jest.fn().mockResolvedValue({ id: ESTABLISHMENT_ID });
    const controller = new EstablishmentsController(
      {
        rotateTransferKey,
      } as unknown as EstablishmentsService,
      {} as unknown as EstablishmentLocationService,
    );
    const dto: UpdateTransferKeyDto = { transferKey: ROTATED_TRANSFER_KEY };

    await expect(
      controller.rotateTransferKey(ESTABLISHMENT_ID, user, dto),
    ).resolves.toEqual({ id: ESTABLISHMENT_ID });
    expect(rotateTransferKey).toHaveBeenCalledWith(
      ACTOR_USER_ID,
      ESTABLISHMENT_ID,
      ROTATED_TRANSFER_KEY,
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
      transferKey: OVER_LONG_TRANSFER_KEY,
    });
    const notString = plainToInstance(UpdateTransferKeyDto, {
      transferKey: NOT_A_STRING_PAYLOAD,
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
        notifyOwnerOnBooking: NOT_A_BOOLEAN,
      }) as object,
    );
    expect(errors.map((error) => error.property)).toEqual([
      'notifyOwnerOnBooking',
    ]);
  });
});

describe('establishment location enrichment after the write', () => {
  const confirmedUpdate = {
    id: ESTABLISHMENT_ID,
    name: VENUE_NAME,
    address: ADDRESS,
    // Coordinates of the previous address still in the row after the update.
    latitude: VENUE_LATITUDE,
    longitude: VENUE_LONGITUDE,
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
      controller.update(ESTABLISHMENT_ID, user, {} as UpdateEstablishmentDto),
    ).resolves.toEqual({
      ...confirmedUpdate,
      latitude: null,
      longitude: null,
      geocodingStatus: GeocodingStatus.pending,
    });
    expect(trySync).toHaveBeenCalledWith(ESTABLISHMENT_ID);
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
      controller.update(ESTABLISHMENT_ID, user, {} as UpdateEstablishmentDto),
    ).rejects.toBe(failure);
    expect(trySync).not.toHaveBeenCalled();
  });

  it('traslada el alta al enriquecimiento tolerante a fallos', async () => {
    const created = { id: ESTABLISHMENT_ID, name: VENUE_NAME, city: CITY };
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

describe('MyEstablishmentsController', () => {
  const dto = MY_VENUE_BODY;

  it('delega crear sede propia con ownerUserId del actor y completa la ubicación', async () => {
    const create = jest.fn().mockResolvedValue({ id: ESTABLISHMENT_ID });
    const trySync = jest.fn().mockResolvedValue({
      city: CITY,
      latitude: CLIENT_LATITUDE,
      longitude: CLIENT_LONGITUDE,
      geocodingStatus: GeocodingStatus.ok,
    });
    const controller = new MyEstablishmentsController(
      {
        create,
        listMine: jest.fn(),
      } as unknown as EstablishmentsService,
      { trySync } as unknown as EstablishmentLocationService,
    );

    await expect(
      controller.createMine(
        { userId: ACTOR_USER_ID, sessionId: SECOND_SESSION_ID, client: CLIENT_WEB },
        dto,
        REQUEST_ID,
      ),
    ).resolves.toEqual({
      id: ESTABLISHMENT_ID,
      city: CITY,
      latitude: CLIENT_LATITUDE,
      longitude: CLIENT_LONGITUDE,
      geocodingStatus: GeocodingStatus.ok,
    });

    expect(create).toHaveBeenCalledWith(
      ACTOR_USER_ID,
      {
        ...dto,
        ownerUserId: ACTOR_USER_ID,
      },
      REQUEST_ID,
    );
    expect(trySync).toHaveBeenCalledWith(ESTABLISHMENT_ID);
  });

  it('responde el alta guardada cuando el enriquecimiento de ubicación falla', async () => {
    const create = jest.fn().mockResolvedValue({ id: ESTABLISHMENT_ID, slug: SLUG });
    const trySync = jest.fn().mockResolvedValue(null);
    const controller = new MyEstablishmentsController(
      {
        create,
        listMine: jest.fn(),
      } as unknown as EstablishmentsService,
      { trySync } as unknown as EstablishmentLocationService,
    );

    await expect(
      controller.createMine(
        { userId: ACTOR_USER_ID, sessionId: SECOND_SESSION_ID, client: CLIENT_WEB },
        dto,
      ),
    ).resolves.toEqual({
      id: ESTABLISHMENT_ID,
      slug: SLUG,
      latitude: null,
      longitude: null,
      geocodingStatus: GeocodingStatus.pending,
    });
  });

  it('propaga un alta fallida sin enmascararla como fallo de ubicación', async () => {
    const failure = new AppError(
      409,
      'SLUG_TAKEN',
      'El slug ya está ocupado.',
    );
    const create = jest.fn().mockRejectedValue(failure);
    const trySync = jest.fn();
    const controller = new MyEstablishmentsController(
      {
        create,
        listMine: jest.fn(),
      } as unknown as EstablishmentsService,
      { trySync } as unknown as EstablishmentLocationService,
    );

    await expect(
      controller.createMine(
        { userId: ACTOR_USER_ID, sessionId: SECOND_SESSION_ID, client: CLIENT_WEB },
        dto,
      ),
    ).rejects.toBe(failure);
    expect(trySync).not.toHaveBeenCalled();
  });
});
