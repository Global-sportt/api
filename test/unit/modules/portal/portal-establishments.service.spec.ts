jest.mock('@cerbos/orm-prisma', () => ({ queryPlanToPrisma: jest.fn() }));

import { AppError } from '@/common/errors/app-error';
import type {
  EstablishmentsService,
} from '@/modules/establishments/establishments.service';
import type { PrismaService } from '@/prisma/prisma.service';
import type {
  PortalEstablishmentDto,
} from '@/modules/portal/dto/portal-establishment.dto';
import {
  PortalEstablishmentsService,
} from '@/modules/portal/portal-establishments.service';
import { ACTOR_ID, OTHER_OWNER_USER_ID, OWNER_EMAIL, OWNER_EMAIL_LOWERCASE, VENUE_NAME, VENUE_SLUG } from './mocks/portal-fixtures';



function build(overrides: {
  actor?: { email: string } | null;
  createParsed?: jest.Mock;
} = {}) {
  const createParsed =
    overrides.createParsed ?? jest.fn().mockResolvedValue({ id: 'est-1' });
  const findUnique = jest
    .fn()
    .mockResolvedValue(
      overrides.actor === undefined ? { email: OWNER_EMAIL } : overrides.actor,
    );

  const service = new PortalEstablishmentsService(
    { user: { findUnique } } as unknown as PrismaService,
    { createParsed } as unknown as EstablishmentsService,
  );

  return { service, createParsed, findUnique };
}

type Preflight = (tx: {
  establishment: { findUnique: jest.Mock };
}) => Promise<void>;

function preflightOf(createParsed: jest.Mock): Preflight {
  const call = createParsed.mock.calls[0] as unknown[];
  expect(typeof call[3]).toBe('function');
  return call[3] as Preflight;
}

const dto: PortalEstablishmentDto = {
  name: VENUE_NAME,
  slug: VENUE_SLUG,
  transferKey: 'llave-transferencia',
};

describe('PortalEstablishmentsService', () => {
  it('fuerza al actor como owner y usa su correo como contacto por defecto', async () => {
    const { service, createParsed, findUnique } = build();

    await service.create(ACTOR_ID, dto, 'clave-123');

    expect(findUnique).toHaveBeenCalledWith({
      where: { id: ACTOR_ID },
      select: { email: true },
    });
    expect(createParsed).toHaveBeenCalledWith(
      ACTOR_ID,
      expect.objectContaining({
        ownerUserId: ACTOR_ID,
        name: VENUE_NAME,
        slug: VENUE_SLUG,
        contactEmail: OWNER_EMAIL_LOWERCASE,
      }),
      'clave-123',
      expect.any(Function),
    );
  });

  it('ignora cualquier owner ajeno: el ownerUserId enviado al servicio es el actor', async () => {
    const { service, createParsed } = build();

    await service.create(
      ACTOR_ID,
      {
        ...dto,
        // Defensa en profundidad: aunque un llamador interno agregue la
        // propiedad, el servicio la sobrescribe con el actor.
        ownerUserId: OTHER_OWNER_USER_ID,
      } as PortalEstablishmentDto,
      undefined,
    );

    const [, parsed] = createParsed.mock.calls[0] as [string, { ownerUserId: string }];
    expect(parsed.ownerUserId).toBe(ACTOR_ID);
  });

  it('rechaza un actor que ya no existe en la base', async () => {
    const { service, createParsed } = build({ actor: null });

    await expect(service.create(ACTOR_ID, dto)).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
    expect(createParsed).not.toHaveBeenCalled();
  });

  it('propaga el error de sede inválida sin escribir nada', async () => {
    const { service, createParsed } = build();

    await expect(
      service.create(ACTOR_ID, { ...dto, transferKey: 'x' }),
    ).rejects.toBeInstanceOf(AppError);
    expect(createParsed).not.toHaveBeenCalled();
  });

  it('responde slug ocupado desde el preflight transaccional, sin escribir', async () => {
    const { service, createParsed } = build();

    await service.create(ACTOR_ID, dto);

    const tx = {
      establishment: { findUnique: jest.fn().mockResolvedValue({ id: 'est-existente' }) },
    };

    await expect(preflightOf(createParsed)(tx)).rejects.toMatchObject({
      code: 'ESTABLISHMENT_SLUG_TAKEN',
    });
    expect(tx.establishment.findUnique).toHaveBeenCalledWith({
      where: { slug: VENUE_SLUG },
      select: { id: true },
    });
  });

  it('el preflight deja pasar el slug libre', async () => {
    const { service, createParsed } = build();

    await service.create(ACTOR_ID, dto);

    const tx = {
      establishment: { findUnique: jest.fn().mockResolvedValue(null) },
    };

    await expect(preflightOf(createParsed)(tx)).resolves.toBeUndefined();
  });
});
