import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/prisma/prisma.service';
import type { CreateNewsDto } from './dto/create-news.dto';
import type { ListNewsQueryDto } from './dto/list-news-query.dto';
import { decodeNewsListCursor, encodeNewsListCursor } from './news-list-cursor';
import {
  NEWS_LIST_DEFAULT_LIMIT,
  NEWS_LIST_MAX_LIMIT,
} from './dto/list-news-query.dto';
import type { NewsPageResponse, NewsResponse } from './news.types';

const NEWS_SELECT = {
  id: true,
  establishmentId: true,
  authorId: true,
  title: true,
  body: true,
  publishedAt: true,
} satisfies Prisma.NewsSelect;

type NewsRow = Prisma.NewsGetPayload<{ select: typeof NEWS_SELECT }>;

/**
 * Noticias generales y de sede.
 *
 * Son la misma tabla con `establishment_id` opcional, pero dos listados
 * distintos: las generales se sirven por `/news` a cualquier usuario
 * autenticado y las de sede por `/establishments/:id/news`. El listado nunca
 * mezcla ambos ámbitos, así que una noticia de una sede no aparece en el muro
 * general.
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

  private async create(
    establishmentId: string | null,
    authorId: string,
    dto: CreateNewsDto,
  ): Promise<NewsResponse> {
    const title = typeof dto.title === 'string' ? dto.title.trim() : '';
    const body = typeof dto.body === 'string' ? dto.body.trim() : '';

    // Defensa en profundidad: el DTO ya valida, pero un servicio llamado desde
    // otro módulo no debe poder escribir una noticia vacía ni una fuera de rango.
    if (title.length < 3 || title.length > 160) {
      throw validationError('title', 'El título debe tener entre 3 y 160 caracteres.');
    }

    if (body.length < 1 || body.length > 5000) {
      throw validationError('body', 'El texto debe tener entre 1 y 5000 caracteres.');
    }

    const created = await this.prisma.news.create({
      data: { establishmentId, authorId, title, body },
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
  };
}

function validationError(field: string, message: string): AppError {
  return new AppError(400, 'VALIDATION_ERROR', message, [
    { field, constraints: [message] },
  ]);
}
