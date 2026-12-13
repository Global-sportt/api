jest.mock('@cerbos/orm-prisma', () => ({ queryPlanToPrisma: jest.fn() }));

import { AppError } from '@/common/errors/app-error';
import type { EstablishmentsService } from '@/modules/establishments/establishments.service';
import type { PrismaService } from '@/prisma/prisma.service';
import type { PortalEstablishmentDto } from './dto/portal-establishment.dto';
import { PortalEstablishmentsService } from './portal-establishments.service';

const ACTOR_ID = '11111111-1111-4111-8111-111111111111';

function build(overrides: {
  actor?: { email: string } | null;
  createParsed?: jest.Mock;
} = {}) {
  const createParsed =
    overrides.createParsed ?? jest.fn().mockResolvedValue({ id: 'est-1' });
  const findUnique = jest
    .fn()
    .mockResolvedValue(
      overrides.actor === undefined ? { email: 'Dueno@Example.com' } : overrides.actor,
    );

  const service = new PortalEstablishmentsService(
    { user: { findUnique } } as unknown as PrismaService,
    { createParsed } as unknown as EstablishmentsService,
  );

  return { service, createParsed, findUnique };
}

const dto: PortalEstablishmentDto = {
  name: 'Cancha Norte',
  slug: 'cancha-norte',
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
        name: 'Cancha Norte',
        slug: 'cancha-norte',
        contactEmail: 'dueno@example.com',
      }),
      'clave-123',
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
        ownerUserId: '22222222-2222-4222-8222-222222222222',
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
});
