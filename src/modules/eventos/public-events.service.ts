import { Injectable } from '@nestjs/common';
import {
  CompetitionStatus,
  CompetitionVisibility,
  EstablishmentStatus,
  Prisma,
} from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/prisma/prisma.service';
import type { ListPublicEventsQueryDto } from './dto/public-event.dto';

const DEFAULT_PAGE_SIZE = 12;
const MAX_PAGE_SIZE = 48;

/**
 * Capacidad de plan que habilita el bloque de eventos. Una competencia de una
 * sede sin ella no se publica: el catálogo anónimo no ofrece eventos que la
 * sede ya no puede gestionar.
 */
const EVENT_CAPABILITY_CODE = 'eventos.gestionar';

/**
 * Proyección pública. Deja fuera el costo, las reglas, el premio, los criterios
 * de desempate y todo dato de contacto de la sede: la ruta es anónima y solo
 * publica lo que la tarjeta del portal necesita.
 */
const PUBLIC_EVENT_SELECT = {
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
} satisfies Prisma.CompetitionSelect;

/**
 * Universo del catálogo público: competencias publicadas, visibles al público,
 * de sedes activas cuyo plan conserva `eventos.gestionar`. Las privadas, los
 * borradores y las sedes suspendidas quedan fuera de toda respuesta.
 */
const PUBLIC_EVENT_WHERE = {
  status: CompetitionStatus.published,
  visibility: CompetitionVisibility.public,
  establishment: {
    status: EstablishmentStatus.active,
    plan: {
      benefits: { some: { capabilityCode: EVENT_CAPABILITY_CODE } },
    },
  },
} satisfies Prisma.CompetitionWhereInput;

type PublicEventRow = Prisma.CompetitionGetPayload<{
  select: typeof PUBLIC_EVENT_SELECT;
}>;

export interface PublicEventEstablishment {
  id: string;
  name: string;
  slug: string;
  city: string | null;
}

export interface PublicEvent {
  id: string;
  name: string;
  sport: string;
  establishment: PublicEventEstablishment;
  startsAt: string | null;
  endsAt: string | null;
  remainingSlots: number | null;
  registrationOpen: boolean;
}

export interface PublicEventPage {
  items: PublicEvent[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

/**
 * Vitrina anónima de eventos deportivos.
 *
 * Sirve el catálogo público del portal sin token. La visibilidad la decide una
 * sola condición de base de datos (`PUBLIC_EVENT_WHERE`): publicada, `public`,
 * sede activa y con la capacidad `eventos.gestionar` en su plan. No hay
 * fallback permisivo y el detalle no distingue motivos: cualquier fila fuera
 * de ese universo responde el mismo 404.
 *
 * Los cupos no se inventan: `remainingSlots` es `null` mientras el modelo no
 * declare aforo, y `registrationOpen` solo depende del estado y del plazo de
 * cierre de inscripción.
 */
@Injectable()
export class PublicEventsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Página del catálogo, ordenada por inicio y nombre. */
  async listPublic(
    query: ListPublicEventsQueryDto = {},
  ): Promise<PublicEventPage> {
    const rows = await this.prisma.competition.findMany({
      where: PUBLIC_EVENT_WHERE,
      select: PUBLIC_EVENT_SELECT,
      orderBy: [{ startsAt: { sort: 'asc', nulls: 'last' } }, { name: 'asc' }],
    });

    const city = query.city?.trim();
    const sport = query.sport?.trim();
    const now = new Date();
    const events = rows
      .filter((row) => matchesCity(row.establishment.city, city))
      .filter((row) => matchesSport(row.sport, sport))
      .map((row) => toPublicEvent(row, now));

    const pageSize = normalizePageSize(query.pageSize);
    const total = events.length;
    const totalPages = total === 0 ? 0 : Math.ceil(total / pageSize);
    const page = Math.min(normalizePage(query.page), Math.max(totalPages, 1));
    const start = (page - 1) * pageSize;

    return {
      items: events.slice(start, start + pageSize),
      page,
      pageSize,
      total,
      totalPages,
    };
  }

  /**
   * Detalle público. Mismo item que la página y mismo 404 para inexistente,
   * borrador, privada, sede inactiva o plan sin eventos: la ruta anónima no
   * revela el motivo.
   */
  async getPublic(eventId: string): Promise<PublicEvent> {
    const row = await this.prisma.competition.findFirst({
      where: { ...PUBLIC_EVENT_WHERE, id: eventId },
      select: PUBLIC_EVENT_SELECT,
    });

    if (!row) {
      throw new AppError(
        404,
        'COMPETITION_NOT_FOUND',
        'El evento no existe o no está disponible.',
      );
    }

    return toPublicEvent(row, new Date());
  }
}

function toPublicEvent(row: PublicEventRow, now: Date): PublicEvent {
  return {
    id: row.id,
    name: row.name,
    sport: row.sport.name,
    establishment: {
      id: row.establishment.id,
      name: row.establishment.name,
      slug: row.establishment.slug,
      city: row.establishment.city?.trim() || null,
    },
    startsAt: toIsoString(row.startsAt),
    endsAt: toIsoString(row.endsAt),
    // Sin aforo declarado en el modelo: no se deduce de las inscripciones.
    remainingSlots: null,
    registrationOpen: isRegistrationOpen(row, now),
  };
}

function toIsoString(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

/**
 * La inscripción está abierta solo si la competencia se publicó y su plazo de
 * cierre sigue vigente (o no tiene fecha). Un borrador nunca abre inscripción.
 */
function isRegistrationOpen(row: PublicEventRow, now: Date): boolean {
  if (row.status !== CompetitionStatus.published) return false;
  if (!row.registrationClosesAt) return true;
  return row.registrationClosesAt.getTime() >= now.getTime();
}

/**
 * Clave de comparación tolerante: sin mayúsculas, sin acentos y con los signos
 * convertidos a guiones. Así `Bogotá`, `bogota` y `BOGOTA` son la misma ciudad,
 * igual que en el catálogo de sedes.
 */
function slugKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function matchesCity(stored: string | null, filter: string | undefined): boolean {
  if (!filter) return true;
  if (!stored) return false;
  const key = slugKey(filter);
  return key.length > 0 && slugKey(stored) === key;
}

/** El filtro acepta el nombre visible (`Fútbol`) y el código (`futbol`). */
function matchesSport(
  sport: { code: string; name: string },
  filter: string | undefined,
): boolean {
  if (!filter) return true;
  const key = slugKey(filter);
  if (!key) return true;
  return slugKey(sport.code) === key || slugKey(sport.name) === key;
}

function normalizePage(value: number | undefined): number {
  return value && value >= 1 ? Math.floor(value) : 1;
}

function normalizePageSize(value: number | undefined): number {
  if (!value || value < 1) return DEFAULT_PAGE_SIZE;
  return Math.min(Math.floor(value), MAX_PAGE_SIZE);
}
