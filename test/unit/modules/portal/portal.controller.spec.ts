jest.mock('@cerbos/orm-prisma', () => ({ queryPlanToPrisma: jest.fn() }));

import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ValidationPipe } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { IS_PUBLIC_KEY } from '@/common/decorators/public.decorator';
import {
  AUTHENTICATED_ONLY_METADATA_KEY,
} from '@/common/authz/authenticated-only.decorator';
import type { AuthenticatedPrincipal } from '@/common/types/express';
import type {
  OwnerOnboardingService,
} from '@/modules/portal/owner-onboarding.service';
import type {
  PortalEstablishmentsService,
} from '@/modules/portal/portal-establishments.service';
import { PortalController } from '@/modules/portal/portal.controller';
import {
  PortalEstablishmentDto,
} from '@/modules/portal/dto/portal-establishment.dto';
import type {
  OwnerOnboardingDto,
} from '@/modules/portal/dto/owner-onboarding.dto';
import { ACTOR_ID, VENUE_NAME, VENUE_SLUG } from './mocks/portal-fixtures';


const SUBJECT = PortalController.prototype as unknown as Record<
  string,
  (...args: unknown[]) => unknown
>;

const user: AuthenticatedPrincipal = {
  userId: 'user-1',
  sessionId: 'session-1',
  // El alta del portal solo se sirve a la sesión web; el principal lo declara
  // explícitamente para que el contrato de procedencia siga tipado.
  client: 'web',
};

const meta = { requestId: 'req-1', headers: {} };

function portalController(overrides: {
  onboarding?: Partial<OwnerOnboardingService>;
  establishments?: Partial<PortalEstablishmentsService>;
} = {}) {
  const onboardOwner = jest
    .fn()
    .mockResolvedValue({ user: { id: 'u1' } });
  const create = jest.fn().mockResolvedValue({ id: 'e1' });

  return {
    controller: new PortalController(
      { onboardOwner, ...overrides.onboarding } as unknown as OwnerOnboardingService,
      { create, ...overrides.establishments } as unknown as PortalEstablishmentsService,
    ),
    onboardOwner,
    create,
  };
}

describe('PortalController', () => {
  it('declara POST portal/owner-onboarding como ruta pública 201', () => {
    expect(Reflect.getMetadata(PATH_METADATA, SUBJECT.ownerOnboarding)).toBe(
      'owner-onboarding',
    );
    expect(Reflect.getMetadata(METHOD_METADATA, SUBJECT.ownerOnboarding)).toBe(
      RequestMethod.POST,
    );
    expect(
      Reflect.getMetadata(IS_PUBLIC_KEY, SUBJECT.ownerOnboarding),
    ).toBe(true);
    expect(
      Reflect.getMetadata(AUTHENTICATED_ONLY_METADATA_KEY, SUBJECT.ownerOnboarding),
    ).toBeUndefined();
  });

  it('declara POST portal/establishments como autenticado (sin @Public)', () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, SUBJECT.createEstablishment),
    ).toBe('establishments');
    expect(
      Reflect.getMetadata(METHOD_METADATA, SUBJECT.createEstablishment),
    ).toBe(RequestMethod.POST);
    expect(
      Reflect.getMetadata(AUTHENTICATED_ONLY_METADATA_KEY, SUBJECT.createEstablishment),
    ).toBe(true);
    expect(
      Reflect.getMetadata(IS_PUBLIC_KEY, SUBJECT.createEstablishment),
    ).toBeUndefined();
  });

  it('el onboarding delega en el servicio con metadata de la petición', async () => {
    const { controller, onboardOwner } = portalController();
    const dto = {} as OwnerOnboardingDto;

    await expect(controller.ownerOnboarding(dto, meta as never)).resolves.toEqual(
      { user: { id: 'u1' } },
    );
    expect(onboardOwner).toHaveBeenCalledWith(dto, {
      requestId: undefined,
      ipHash: undefined,
      userAgent: undefined,
    });
  });

  it('el alta de sede usa el actor como owner y propaga la Idempotency-Key', async () => {
    const { controller, create } = portalController();
    const dto = {
      name: VENUE_NAME,
      slug: VENUE_SLUG,
      transferKey: 'llave-transferencia',
    } as PortalEstablishmentDto;

    await expect(
      controller.createEstablishment(user, dto, 'clave-123'),
    ).resolves.toEqual({ id: 'e1' });
    expect(create).toHaveBeenCalledWith('user-1', dto, 'clave-123');
  });

  it('rechaza ownerUserId externo con la whitelist estricta del pipe global', async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    });
    const body = plainToInstance(PortalEstablishmentDto, {
      name: VENUE_NAME,
      slug: VENUE_SLUG,
      transferKey: 'llave-transferencia',
      ownerUserId: ACTOR_ID,
    });

    await expect(
      pipe.transform(body, {
        type: 'body',
        metatype: PortalEstablishmentDto,
      }),
    ).rejects.toThrow();
  });

  it('exige transferKey y rechaza un slug con mayúsculas o espacios', async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    });

    const missingKey = plainToInstance(PortalEstablishmentDto, {
      name: VENUE_NAME,
      slug: VENUE_SLUG,
    });
    await expect(
      pipe.transform(missingKey, {
        type: 'body',
        metatype: PortalEstablishmentDto,
      }),
    ).rejects.toThrow();

    const badSlug = plainToInstance(PortalEstablishmentDto, {
      name: VENUE_NAME,
      slug: VENUE_NAME,
      transferKey: 'llave-transferencia',
    });
    await expect(
      pipe.transform(badSlug, {
        type: 'body',
        metatype: PortalEstablishmentDto,
      }),
    ).rejects.toThrow();
  });
});
