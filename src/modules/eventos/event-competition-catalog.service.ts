import { Injectable } from '@nestjs/common';
import { CompetitionVisibility } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/prisma/prisma.service';
import {
  CompetitionDto,
  PlayerCompetitionsQueryDto,
} from './dto/competition.dto';
import { COMPETITION_INCLUDE, toCompetitionDto } from './event-competition.shared';

const PUBLIC_VISIBLE_STATUSES = ['published', 'in_progress', 'finished'] as const;

/**
 * Competencias visibles para un jugador: publicadas, en juego o terminadas.
 * Un borrador no se expone por la ruta pública. Rellena el estado de la
 * inscripción del actor (individual o de su equipo) cuando existe.
 */
@Injectable()
export class EventCompetitionCatalogService {
  constructor(private readonly prisma: PrismaService) {}

  async listPublished(
    query: PlayerCompetitionsQueryDto,
    userId?: string,
  ): Promise<CompetitionDto[]> {
    const competitions = await this.prisma.competition.findMany({
      where: {
        establishmentId: query.establishmentId,
        status: { in: [...PUBLIC_VISIBLE_STATUSES] },
        visibility: CompetitionVisibility.public,
        ...(query.sportCode ? { sport: { code: query.sportCode } } : {}),
      },
      include: COMPETITION_INCLUDE,
      orderBy: [
        { startsAt: { sort: 'asc', nulls: 'last' } },
        { createdAt: 'asc' },
      ],
    });

    const registrations = await this.registrationsForActor(
      competitions.map((competition) => competition.id),
      userId,
    );

    return competitions.map((competition) =>
      toCompetitionDto(competition, registrations.get(competition.id)),
    );
  }

  async getPublished(
    competitionId: string,
    userId?: string,
  ): Promise<CompetitionDto> {
    const competition = await this.prisma.competition.findFirst({
      where: {
        id: competitionId,
        status: { in: [...PUBLIC_VISIBLE_STATUSES] },
        visibility: CompetitionVisibility.public,
      },
      include: COMPETITION_INCLUDE,
    });

    if (!competition) {
      throw new AppError(
        404,
        'COMPETITION_NOT_FOUND',
        'La competencia no está disponible.',
      );
    }

    const registrations = await this.registrationsForActor(
      [competition.id],
      userId,
    );

    return toCompetitionDto(competition, registrations.get(competition.id));
  }

  /** Primera inscripción del actor (propia o de su equipo) por competencia. */
  private async registrationsForActor(
    competitionIds: string[],
    userId?: string,
  ): Promise<Map<string, { status: string; teamId: string | null }>> {
    if (!userId || competitionIds.length === 0) return new Map();

    const registrations = await this.prisma.registration.findMany({
      where: {
        competitionId: { in: competitionIds },
        OR: [{ userId }, { team: { members: { some: { userId } } } }],
      },
      select: { competitionId: true, status: true, teamId: true },
      orderBy: { createdAt: 'asc' },
    });

    const byCompetition = new Map<
      string,
      { status: string; teamId: string | null }
    >();
    for (const registration of registrations) {
      if (!byCompetition.has(registration.competitionId)) {
        byCompetition.set(registration.competitionId, {
          status: registration.status,
          teamId: registration.teamId,
        });
      }
    }

    return byCompetition;
  }
}
