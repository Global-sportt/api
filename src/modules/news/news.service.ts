import { Injectable } from '@nestjs/common';
import { EstablishmentStatus, NewsStatus, Prisma } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/prisma/prisma.service';
import type { CreateNewsDto } from './dto/create-news.dto';
import type { ListNewsQueryDto } from './dto/list-news-query.dto';
import { decodeNewsListCursor, encodeNewsListCursor } from './news-list-cursor';
import {
  NEWS_LIST_DEFAULT_LIMIT,
  NEWS_LIST_MAX_LIMIT,
} from './dto/list-news-query.dto';
import type {
  NewsPageResponse,
  NewsResponse,
  PublicNewsPageResponse,
  PublicNewsResponse,
} from './news.types';

const NEWS_SELECT = {
  id: true,
  establishmentId: true,
  authorId: true,
  title: true,
  body: true,
  publishedAt: true,
  endsAt: true,
} satisfies Prisma.NewsSelect;

/**
 * Proyección pública: sin `authorId`. El feed anónimo no expone quién publicó.
 */
const PUBLIC_NEWS_SELECT = {
  id: true,
  establishmentId: true,
  title: true,
  body: true,
  publishedAt: true,
  endsAt: true,
} satisfies Prisma.NewsSelect;

type NewsRow = Prisma.NewsGetPayload<{ select: typeof NEWS_SELECT }>;
type PublicNewsRow = Prisma.NewsGetPayload<{ select: typeof PUBLIC_NEWS_SELECT }>;

/**
 * Noticias generales y de sede.
 *
 * Son la misma tabla con `establishment_id` opcional, pero dos listados
 * distintos: las generales se sirven por `/news` a cualquier usuario
 * autenticado y las de sede por `/establishments/:id/news`. El listado nunca
 * mezcla ambos ámbitos, así que una noticia de una sede no aparece en el muro
 * general.
 *
 * El feed público (`/public/news`, sin token) es otro listado más: sirve las
 * generales y las de sedes activas, y solo si la noticia está activa, publicada
 * y vigente. Nunca revela `authorId`.
 *
 * Quien puede publicar lo decide Cerbos (`news:create`, plataforma para las
 * generales y alcance de sede para las de sede) más la capacidad
 * `noticias.crear` del plan, que exige `PlanCapabilityGuard`.
 */
@Injectable()
export class NewsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Noticia general: solo el Maestro llega aquí con `news:create` de plataforma. */
  createGeneral(
    authorId: string,
    dto: CreateNewsDto,
  ): Promise<NewsResponse> {
    return this.create(null, authorId, dto);
  }

  /** Noticia de una sede con `noticias.crear` en el plan. */
  createForEstablishment(
    authorId: string,
    establishmentId: string,
    dto: CreateNewsDto,
  ): Promise<NewsResponse> {
    return this.create(establishmentId, authorId, dto);
  }

  /** Muro general: solo noticias sin sede. */
  listGeneral(query: ListNewsQueryDto): Promise<NewsPageResponse> {
    return this.list(null, query);
  }

  /** Noticias de la sede indicada. */
  listForEstablishment(
    establishmentId: string,
    query: ListNewsQueryDto,
  ): Promise<NewsPageResponse> {
    return this.list(establishmentId, query);
  }

  /**
   * Feed público: generales y de sede activa, activas, publicadas y vigentes.
   * Sin token; es la única superficie anónima de noticias.
   */
  async listPublic(query: ListNewsQueryDto): Promise<PublicNewsPageResponse> {
    const limit = clampLimit(query.limit);
    const cursor = query.cursor ? decodeNewsListCursor(query.cursor) : undefined;

    const rows = await this.prisma.news.findMany({
      where: {
        AND: [
          ...publicVisibilityFilters(),
          ...cursorFilters(cursor),
        ],
      },
      select: PUBLIC_NEWS_SELECT,
      orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];

    return {
      items: page.map(toPublicNewsResponse),
      nextCursor:
        hasMore && last
          ? encodeNewsListCursor({
              publishedAt: last.publishedAt.toISOString(),
              id: last.id,
            })
          : null,
      hasMore,
    };
  }

  /**
   * Detalle público: misma visibilidad que el feed y 404 uniforme. No se
   * distingue "no existe" de "inactiva", "caducada" o "sede suspendida": el
   * motivo no es asunto de una petición anónima.
   */
  async getPublicById(newsId: string): Promise<PublicNewsResponse> {
    const news = await this.prisma.news.findFirst({
      where: {
        id: newsId,
        AND: publicVisibilityFilters(),
      },
      select: PUBLIC_NEWS_SELECT,
    });

    if (!news) {
      throw new AppError(404, 'NEWS_NOT_FOUND', 'La noticia no existe.');
    }

    return toPublicNewsResponse(news);
  }

  private async create(
    establishmentId: string | null,
    authorId: string,
    dto: CreateNewsDto,
  ): Promise<NewsResponse> {
    const title = typeof dto.title === 'string' ? dto.title.trim() : '';
    const body = typeof dto.body === 'string' ? dto.body.trim() : '';
    const endsAt = parseEndsAt(dto.endsAt);

    // Defensa en profundidad: el DTO ya valida, pero un servicio llamado desde
    // otro módulo no debe poder escribir una noticia vacía ni una fuera de rango.
    if (title.length < 3 || title.length > 160) {
      throw validationError('title', 'El título debe tener entre 3 y 160 caracteres.');
    }

    if (body.length < 1 || body.length > 5000) {
      throw validationError('body', 'El texto debe tener entre 1 y 5000 caracteres.');
    }

    const created = await this.prisma.news.create({
      data: { establishmentId, authorId, title, body, endsAt },
      select: NEWS_SELECT,
    });

    return toNewsResponse(created);
  }

  private async list(
    establishmentId: string | null,
    query: ListNewsQueryDto,
  ): Promise<NewsPageResponse> {
    const limit = clampLimit(query.limit);
    const cursor = query.cursor ? decodeNewsListCursor(query.cursor) : undefined;

    const scope: Prisma.NewsWhereInput =
      establishmentId === null
        ? { establishmentId: null }
        : { establishmentId };

    const where: Prisma.NewsWhereInput = cursor
      ? {
          AND: [
            scope,
            {
              OR: [
                { publishedAt: { lt: new Date(cursor.publishedAt) } },
                {
                  publishedAt: new Date(cursor.publishedAt),
                  id: { lt: cursor.id },
                },
              ],
            },
          ],
        }
      : scope;

    const rows = await this.prisma.news.findMany({
      where,
      select: NEWS_SELECT,
      orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];

    return {
      items: page.map(toNewsResponse),
      nextCursor:
        hasMore && last
          ? encodeNewsListCursor({
              publishedAt: last.publishedAt.toISOString(),
              id: last.id,
            })
          : null,
      hasMore,
    };
  }
}

/**
 * Condiciones de visibilidad pública. Se usan tanto en el feed como en el
 * detalle para que una noticia no pueda salir por una ruta y no por la otra.
 *
 * "Público" no es solo `status`: una noticia de una sede suspendida tampoco es
 * pública aunque siga activa, y una publicación programada a futuro no lo es
 * hasta su hora.
 */
function publicVisibilityFilters(now: Date = new Date()): Prisma.NewsWhereInput[] {
  return [
    { status: NewsStatus.active },
    { publishedAt: { lte: now } },
    {
      OR: [
        { endsAt: null },
        { endsAt: { gte: now } },
      ],
    },
    {
      OR: [
        { establishmentId: null },
        { establishment: { is: { status: EstablishmentStatus.active } } },
      ],
    },
  ];
}

/** Condición de la página siguiente sobre `(publishedAt, id)` descendente. */
function cursorFilters(
  cursor: { publishedAt: string; id: string } | undefined,
): Prisma.NewsWhereInput[] {
  if (!cursor) return [];

  return [
    {
      OR: [
        { publishedAt: { lt: new Date(cursor.publishedAt) } },
        {
          publishedAt: new Date(cursor.publishedAt),
          id: { lt: cursor.id },
        },
      ],
    },
  ];
}

/**
 * Vigencia opcional de la publicación. Sin `endsAt` la noticia no caduca; con
 * valor debe ser futura, porque una noticia que nace caducada sería invisible
 * en el mismo instante de crearse.
 */
function parseEndsAt(value: string | undefined): Date | null {
  if (value === undefined || value === null) return null;

  const endsAt = new Date(value);

  if (Number.isNaN(endsAt.getTime())) {
    throw validationError('endsAt', 'endsAt debe ser una fecha ISO-8601.');
  }

  if (endsAt.getTime() <= Date.now()) {
    throw validationError('endsAt', 'endsAt debe ser una fecha futura.');
  }

  return endsAt;
}

function clampLimit(value: number | undefined): number {
  if (!value || Number.isNaN(value)) return NEWS_LIST_DEFAULT_LIMIT;
  return Math.min(Math.max(Math.trunc(value), 1), NEWS_LIST_MAX_LIMIT);
}

function toNewsResponse(news: NewsRow): NewsResponse {
  return {
    id: news.id,
    establishmentId: news.establishmentId,
    authorId: news.authorId,
    title: news.title,
    body: news.body,
    publishedAt: news.publishedAt.toISOString(),
    endsAt: news.endsAt ? news.endsAt.toISOString() : null,
  };
}

function toPublicNewsResponse(news: PublicNewsRow): PublicNewsResponse {
  return {
    id: news.id,
    establishmentId: news.establishmentId,
    title: news.title,
    body: news.body,
    publishedAt: news.publishedAt.toISOString(),
    endsAt: news.endsAt ? news.endsAt.toISOString() : null,
  };
}

function validationError(field: string, message: string): AppError {
  return new AppError(400, 'VALIDATION_ERROR', message, [
    { field, constraints: [message] },
  ]);
}
