import { BadRequestException } from '@nestjs/common';
import type { AppError } from '@/common/errors/app-error';
import type { PrismaService } from '@/prisma/prisma.service';
import { NewsService } from '@/modules/news/news.service';
import { AUTHOR_ID, ESTABLISHMENT_ID, NEWS_A_ID, NEWS_B_ID, NEWS_C_ID, OTHER_ID } from './mocks/news-fixtures';



function newsRow(overrides: Record<string, unknown> = {}) {
  return {
    id: OTHER_ID,
    establishmentId: null,
    authorId: AUTHOR_ID,
    title: 'Torneo de verano',
    body: 'Inscripciones abiertas hasta el viernes.',
    publishedAt: new Date('2026-12-13T10:00:00.000Z'),
    endsAt: null,
    ...overrides,
  };
}

type PrismaMock = {
  news: { create: jest.Mock; findMany: jest.Mock; findFirst: jest.Mock };
};

function buildPrisma(): PrismaMock {
  return {
    news: {
      create: jest.fn().mockImplementation(({ data }) =>
        Promise.resolve(
          newsRow({
            establishmentId: data.establishmentId,
            title: data.title,
            body: data.body,
            endsAt: data.endsAt ?? null,
          }),
        ),
      ),
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
    },
  };
}

function buildService(prisma: PrismaMock = buildPrisma()) {
  return { service: new NewsService(prisma as unknown as PrismaService), prisma };
}

async function expectAppError(
  promise: Promise<unknown>,
  code: string,
  status: number,
): Promise<void> {
  const error = await promise.catch((caught: unknown) => caught);

  expect(error).toMatchObject({ code });
  expect((error as AppError).getStatus()).toBe(status);
}

describe('NewsService.create', () => {
  it('crea una noticia general con establishmentId nulo y recorta el texto', async () => {
    const { service, prisma } = buildService();

    const created = await service.createGeneral(AUTHOR_ID, {
      title: '  Torneo de verano  ',
      body: '  Inscripciones abiertas hasta el viernes.  ',
    });

    expect(prisma.news.create).toHaveBeenCalledWith({
      data: {
        establishmentId: null,
        authorId: AUTHOR_ID,
        title: 'Torneo de verano',
        body: 'Inscripciones abiertas hasta el viernes.',
        endsAt: null,
      },
      select: expect.any(Object),
    });
    expect(created).toEqual({
      id: expect.any(String),
      establishmentId: null,
      authorId: AUTHOR_ID,
      title: 'Torneo de verano',
      body: 'Inscripciones abiertas hasta el viernes.',
      publishedAt: '2026-12-13T10:00:00.000Z',
      endsAt: null,
    });
  });

  it('acepta una vigencia futura y la devuelve en ISO', async () => {
    const { service, prisma } = buildService();
    const endsAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    const created = await service.createGeneral(AUTHOR_ID, {
      title: 'Torneo de verano',
      body: 'Inscripciones abiertas hasta el viernes.',
      endsAt: endsAt.toISOString(),
    });

    expect(prisma.news.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ endsAt }),
      }),
    );
    expect(created.endsAt).toBe(endsAt.toISOString());
  });

  it('rechaza una vigencia ya caducada sin escribir', async () => {
    const { service, prisma } = buildService();

    await expectAppError(
      service.createGeneral(AUTHOR_ID, {
        title: 'Torneo de verano',
        body: 'Inscripciones abiertas hasta el viernes.',
        endsAt: new Date(Date.now() - 1000).toISOString(),
      }),
      'VALIDATION_ERROR',
      400,
    );
    expect(prisma.news.create).not.toHaveBeenCalled();
  });

  it('crea una noticia de sede con el id del establecimiento', async () => {
    const { service, prisma } = buildService();

    await service.createForEstablishment(AUTHOR_ID, ESTABLISHMENT_ID, {
      title: 'Nueva cancha',
      body: 'Abrimos la cancha 4.',
    });

    expect(prisma.news.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ establishmentId: ESTABLISHMENT_ID }),
      }),
    );
  });

  it('rechaza título o texto vacíos aunque el DTO se salte', async () => {
    const { service, prisma } = buildService();

    await expectAppError(
      service.createGeneral(AUTHOR_ID, { title: '  x  ', body: 'Texto' }),
      'VALIDATION_ERROR',
      400,
    );
    await expectAppError(
      service.createGeneral(AUTHOR_ID, { title: 'Titular', body: '   ' }),
      'VALIDATION_ERROR',
      400,
    );
    expect(prisma.news.create).not.toHaveBeenCalled();
  });
});

describe('NewsService.list', () => {
  it('el muro general filtra las noticias sin sede', async () => {
    const { service, prisma } = buildService();

    await service.listGeneral({ limit: 10 });

    expect(prisma.news.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { establishmentId: null },
        take: 11,
      }),
    );
  });

  it('el listado de sede filtra por su id y pagina con cursor', async () => {
    const prisma = buildPrisma();
    prisma.news.findMany.mockResolvedValue([
      newsRow({
        id: NEWS_A_ID,
        establishmentId: ESTABLISHMENT_ID,
        publishedAt: new Date('2026-12-13T12:00:00.000Z'),
      }),
      newsRow({
        id: NEWS_B_ID,
        establishmentId: ESTABLISHMENT_ID,
        publishedAt: new Date('2026-12-13T11:00:00.000Z'),
      }),
    ]);
    const { service } = buildService(prisma);

    const page = await service.listForEstablishment(ESTABLISHMENT_ID, {
      limit: 1,
    });

    expect(page.hasMore).toBe(true);
    expect(page.items).toHaveLength(1);
    expect(page.nextCursor).toEqual(expect.any(String));
    expect(prisma.news.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { establishmentId: ESTABLISHMENT_ID },
        take: 2,
      }),
    );
  });

  it('rechaza un cursor que no es opaco', async () => {
    const { service } = buildService();

    await expect(service.listGeneral({ cursor: 'no-es-un-cursor' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});

describe('NewsService.listPublic', () => {
  it('filtra por estado, vigencia y sede activa sin exponer authorId', async () => {
    const prisma = buildPrisma();
    prisma.news.findMany.mockResolvedValue([
      newsRow({
        id: NEWS_A_ID,
        establishmentId: ESTABLISHMENT_ID,
        endsAt: new Date('2027-01-01T00:00:00.000Z'),
      }),
    ]);
    const { service } = buildService(prisma);

    const page = await service.listPublic({ limit: 10 });

    const call = prisma.news.findMany.mock.calls[0][0];
    expect(call.take).toBe(11);
    expect(call.orderBy).toEqual([{ publishedAt: 'desc' }, { id: 'desc' }]);
    expect(call.where).toEqual({
      AND: [
        { status: 'active' },
        { publishedAt: { lte: expect.any(Date) } },
        { OR: [{ endsAt: null }, { endsAt: { gte: expect.any(Date) } }] },
        {
          OR: [
            { establishmentId: null },
            { establishment: { is: { status: 'active' } } },
          ],
        },
      ],
    });

    expect(page.items).toEqual([
      {
        id: NEWS_A_ID,
        establishmentId: ESTABLISHMENT_ID,
        title: 'Torneo de verano',
        body: 'Inscripciones abiertas hasta el viernes.',
        publishedAt: '2026-12-13T10:00:00.000Z',
        endsAt: '2027-01-01T00:00:00.000Z',
      },
    ]);
    // El feed es anónimo: nunca viaja quién publicó.
    expect(page.items[0]).not.toHaveProperty('authorId');
  });

  it('pagina con cursor descendente sobre (publishedAt, id)', async () => {
    const prisma = buildPrisma();
    prisma.news.findMany.mockResolvedValue([
      newsRow({
        id: NEWS_B_ID,
        publishedAt: new Date('2026-12-13T11:00:00.000Z'),
      }),
      newsRow({
        id: NEWS_C_ID,
        publishedAt: new Date('2026-12-13T10:00:00.000Z'),
      }),
    ]);
    const { service } = buildService(prisma);

    const first = await service.listPublic({ limit: 1 });

    expect(first.hasMore).toBe(true);
    expect(first.items).toHaveLength(1);
    expect(first.nextCursor).toEqual(expect.any(String));

    prisma.news.findMany.mockResolvedValue([]);
    await service.listPublic({ limit: 1, cursor: first.nextCursor as string });

    expect(prisma.news.findMany.mock.calls[1][0].where.AND).toEqual(
      expect.arrayContaining([
        {
          OR: [
            { publishedAt: { lt: new Date('2026-12-13T11:00:00.000Z') } },
            {
              publishedAt: new Date('2026-12-13T11:00:00.000Z'),
              id: { lt: NEWS_B_ID },
            },
          ],
        },
      ]),
    );
  });

  it('rechaza un cursor que no es opaco', async () => {
    const { service } = buildService();

    await expect(service.listPublic({ cursor: 'no-es-un-cursor' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});

describe('NewsService.getPublicById', () => {
  it('responde 404 uniforme cuando la noticia no es visible', async () => {
    const { service } = buildService();

    await expectAppError(
      service.getPublicById(NEWS_A_ID),
      'NEWS_NOT_FOUND',
      404,
    );
  });

  it('aplica la misma visibilidad que el feed y no devuelve authorId', async () => {
    const prisma = buildPrisma();
    prisma.news.findFirst.mockResolvedValue(
      newsRow({
        id: NEWS_A_ID,
        establishmentId: ESTABLISHMENT_ID,
      }),
    );
    const { service } = buildService(prisma);

    const news = await service.getPublicById(
      NEWS_A_ID,
    );

    expect(prisma.news.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: NEWS_A_ID,
          AND: expect.any(Array),
        },
      }),
    );
    expect(news).not.toHaveProperty('authorId');
    expect(news.establishmentId).toBe(ESTABLISHMENT_ID);
  });
});
