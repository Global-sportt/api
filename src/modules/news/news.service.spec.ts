import { BadRequestException } from '@nestjs/common';
import type { AppError } from '@/common/errors/app-error';
import type { PrismaService } from '@/prisma/prisma.service';
import { NewsService } from './news.service';

const ESTABLISHMENT_ID = '0b8f6a2e-4c1d-4e2f-9a3b-5c6d7e8f9a0b';
const AUTHOR_ID = '1f2e3d4c-5b6a-4978-8f1e-2d3c4b5a6978';

function newsRow(overrides: Record<string, unknown> = {}) {
  return {
    id: '2a3b4c5d-6e7f-4a8b-9c0d-1e2f3a4b5c6d',
    establishmentId: null,
    authorId: AUTHOR_ID,
    title: 'Torneo de verano',
    body: 'Inscripciones abiertas hasta el viernes.',
    publishedAt: new Date('2026-12-13T10:00:00.000Z'),
    ...overrides,
  };
}

type PrismaMock = {
  news: { create: jest.Mock; findMany: jest.Mock };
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
          }),
        ),
      ),
      findMany: jest.fn().mockResolvedValue([]),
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
    });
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
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        establishmentId: ESTABLISHMENT_ID,
        publishedAt: new Date('2026-12-13T12:00:00.000Z'),
      }),
      newsRow({
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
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
