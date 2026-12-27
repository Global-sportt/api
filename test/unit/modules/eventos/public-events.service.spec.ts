import {
  CompetitionStatus,
  CompetitionVisibility,
  EstablishmentStatus,
} from '@prisma/client';
import type { PrismaService } from '@/prisma/prisma.service';
import { PublicEventsService } from '@/modules/eventos/public-events.service';
import { CITY, COURT_NAME, COURT_SLUG, OTHER_CITY, OTHER_SPORT_NAME, PUBLIC_COMPETITION_NAME, SOUTH_VENUE_NAME, SOUTH_VENUE_SLUG, SPORT_NAME } from './mocks/event-fixtures';


const STARTS_AT = new Date('2027-03-01T14:00:00.000Z');
const ENDS_AT = new Date('2027-04-30T22:00:00.000Z');
const CLOSES_IN_FUTURE = new Date('2099-02-01T00:00:00.000Z');
const CLOSES_IN_PAST = new Date('2020-02-01T00:00:00.000Z');

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'event-1',
    name: PUBLIC_COMPETITION_NAME,
    status: CompetitionStatus.published,
    startsAt: STARTS_AT,
    endsAt: ENDS_AT,
    registrationClosesAt: CLOSES_IN_FUTURE,
    sport: { code: 'futbol', name: SPORT_NAME },
    establishment: {
      id: 'est-1',
      name: COURT_NAME,
      slug: COURT_SLUG,
      city: CITY,
    },
    ...overrides,
  };
}

function serviceWith(rows: unknown[]) {
  const findMany = jest.fn().mockResolvedValue(rows);
  const findFirst = jest.fn().mockResolvedValue(rows[0] ?? null);
  const service = new PublicEventsService({
    competition: { findMany, findFirst },
  } as unknown as PrismaService);
  return { service, findMany, findFirst };
}

describe('PublicEventsService', () => {
  it('consulta solo eventos publicados y públicos de sedes activas con eventos.gestionar', async () => {
    const { service, findMany } = serviceWith([row()]);

    await service.listPublic();

    const query = findMany.mock.calls[0][0];
    expect(query.where).toMatchObject({
      status: CompetitionStatus.published,
      visibility: CompetitionVisibility.public,
      establishment: {
        status: EstablishmentStatus.active,
        plan: {
          benefits: { some: { capabilityCode: 'eventos.gestionar' } },
        },
      },
    });
    expect(query.orderBy).toEqual([
      { startsAt: { sort: 'asc', nulls: 'last' } },
      { name: 'asc' },
    ]);
  });

  it('proyecta el item público con fechas ISO y sin datos privados', async () => {
    const { service } = serviceWith([row()]);

    const page = await service.listPublic();

    expect(page.items).toEqual([
      {
        id: 'event-1',
        name: PUBLIC_COMPETITION_NAME,
        sport: SPORT_NAME,
        establishment: {
          id: 'est-1',
          name: COURT_NAME,
          slug: COURT_SLUG,
          city: CITY,
        },
        startsAt: STARTS_AT.toISOString(),
        endsAt: ENDS_AT.toISOString(),
        remainingSlots: null,
        registrationOpen: true,
      },
    ]);
  });

  it('nunca selecciona costo, reglas, premio ni contacto de la sede', async () => {
    const { service, findMany } = serviceWith([row()]);

    await service.listPublic();

    const select = findMany.mock.calls[0][0].select;
    expect(select).toEqual({
      id: true,
      name: true,
      status: true,
      startsAt: true,
      endsAt: true,
      registrationClosesAt: true,
      sport: { select: { code: true, name: true } },
      establishment: {
        select: { id: true, name: true, slug: true, city: true },
      },
    });
    expect(Object.keys(select)).not.toEqual(
      expect.arrayContaining([
        'registrationFeeMinor',
        'rules',
        'prize',
        'tiebreakCriteria',
      ]),
    );
  });

  it('deja las fechas y la ciudad en null cuando la sede no las tiene', async () => {
    const { service } = serviceWith([
      row({
        startsAt: null,
        endsAt: null,
        establishment: {
          id: 'est-1',
          name: COURT_NAME,
          slug: COURT_SLUG,
          city: null,
        },
      }),
    ]);

    const [item] = (await service.listPublic()).items;

    expect(item.startsAt).toBeNull();
    expect(item.endsAt).toBeNull();
    expect(item.establishment.city).toBeNull();
  });

  it('cierra la inscripción cuando el plazo ya pasó', async () => {
    const { service } = serviceWith([
      row({ registrationClosesAt: CLOSES_IN_PAST }),
    ]);

    const [item] = (await service.listPublic()).items;

    expect(item.registrationOpen).toBe(false);
  });

  it('abre la inscripción sin fecha de cierre', async () => {
    const { service } = serviceWith([row({ registrationClosesAt: null })]);

    const [item] = (await service.listPublic()).items;

    expect(item.registrationOpen).toBe(true);
  });

  it('no abre la inscripción de un borrador aunque el servicio lo reciba', async () => {
    const { service } = serviceWith([
      row({ status: CompetitionStatus.draft, registrationClosesAt: null }),
    ]);

    const [item] = (await service.listPublic()).items;

    expect(item.registrationOpen).toBe(false);
  });

  it('filtra por ciudad y deporte sin acentos ni mayúsculas', async () => {
    const { service } = serviceWith([
      row(),
      row({
        id: 'event-2',
        sport: { code: 'padel', name: OTHER_SPORT_NAME },
        establishment: {
          id: 'est-2',
          name: SOUTH_VENUE_NAME,
          slug: SOUTH_VENUE_SLUG,
          city: OTHER_CITY,
        },
      }),
    ]);

    const byCity = await service.listPublic({ city: 'bogota' });
    expect(byCity.items.map((item) => item.id)).toEqual(['event-1']);

    const byCode = await service.listPublic({ sport: 'padel' });
    expect(byCode.items.map((item) => item.id)).toEqual(['event-2']);

    const byName = await service.listPublic({ sport: 'PÁDEL' });
    expect(byName.items.map((item) => item.id)).toEqual(['event-2']);
  });

  it('ignora un filtro de ciudad vacío y no rompe con espacios', async () => {
    const { service } = serviceWith([row()]);

    const page = await service.listPublic({ city: '   ' });

    expect(page.total).toBe(1);
  });

  it('pagina con 12 por defecto y acota el tamaño de página', async () => {
    const rows = Array.from({ length: 14 }, (_unused, index) =>
      row({ id: `event-${index}` }),
    );
    const { service } = serviceWith(rows);

    const first = await service.listPublic();
    expect(first).toMatchObject({ page: 1, pageSize: 12, total: 14, totalPages: 2 });
    expect(first.items).toHaveLength(12);

    const second = await service.listPublic({ page: 2 });
    expect(second.items.map((item) => item.id)).toEqual([
      'event-12',
      'event-13',
    ]);

    const capped = await service.listPublic({ pageSize: 500 });
    expect(capped.pageSize).toBe(48);
  });

  it('recorta la página al total real para no devolver listas vacías', async () => {
    const { service } = serviceWith([row()]);

    const page = await service.listPublic({ page: 9 });

    expect(page).toMatchObject({ page: 1, total: 1, totalPages: 1 });
    expect(page.items).toHaveLength(1);
  });

  it('devuelve una página vacía cuando no hay eventos visibles', async () => {
    const { service } = serviceWith([]);

    const page = await service.listPublic();

    expect(page).toEqual({
      items: [],
      page: 1,
      pageSize: 12,
      total: 0,
      totalPages: 0,
    });
  });

  it('el detalle aplica el mismo universo público y devuelve el mismo item', async () => {
    const { service, findFirst } = serviceWith([row()]);

    const item = await service.getPublic('event-1');

    expect(findFirst).toHaveBeenCalledWith({
      where: {
        status: CompetitionStatus.published,
        visibility: CompetitionVisibility.public,
        establishment: {
          status: EstablishmentStatus.active,
          plan: {
            benefits: { some: { capabilityCode: 'eventos.gestionar' } },
          },
        },
        id: 'event-1',
      },
      select: expect.any(Object),
    });
    expect(item).toMatchObject({
      id: 'event-1',
      sport: SPORT_NAME,
      remainingSlots: null,
      registrationOpen: true,
    });
  });

  it('responde el mismo 404 cuando el evento no es visible', async () => {
    const { service } = serviceWith([]);

    await expect(service.getPublic('event-oculto')).rejects.toMatchObject({
      status: 404,
      code: 'COMPETITION_NOT_FOUND',
      message: 'El evento no existe o no está disponible.',
    });
  });

  it('no distingue borrador, privada ni sede inactiva: el 404 no revela el motivo', async () => {
    const { service } = serviceWith([]);

    const privateEvent = service.getPublic('event-privado');
    const draft = service.getPublic('event-borrador');
    const inactive = service.getPublic('event-sede-inactiva');

    await expect(privateEvent).rejects.toMatchObject({
      status: 404,
      message: 'El evento no existe o no está disponible.',
    });
    await expect(draft).rejects.toMatchObject({
      status: 404,
      message: 'El evento no existe o no está disponible.',
    });
    await expect(inactive).rejects.toMatchObject({
      status: 404,
      message: 'El evento no existe o no está disponible.',
    });
  });
});
