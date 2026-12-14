import { Injectable } from '@nestjs/common';
import { EstablishmentStatus, Prisma } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/prisma/prisma.service';
import { EventVenueAccessService } from './event-venue-access.service';
import { uniqueIds } from './event-competition.shared';

/**
 * Sedes participantes de una competencia multisede.
 *
 * La sede dueña de la ruta siempre participa y ocupa el lugar primario; cada
 * sede extra tiene que existir, estar activa y ser gestionada por el actor
 * (permiso `eventos:manage` y capacidad `eventos.gestionar` de esa sede, no de
 * la ruta).
 */
@Injectable()
export class EventCompetitionVenuesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly venues: EventVenueAccessService,
  ) {}

  /** Sedes de una competencia nueva: la de la ruta primero, luego las extra. */
  async resolveVenues(
    actorId: string,
    establishmentId: string,
    requested?: string[],
  ): Promise<string[]> {
    const extras = uniqueIds(requested).filter((id) => id !== establishmentId);
    if (extras.length === 0) return [establishmentId];

    const activeVenues = await this.prisma.establishment.findMany({
      where: { id: { in: extras }, status: EstablishmentStatus.active },
      select: { id: true },
    });
    const activeIds = new Set(activeVenues.map((venue) => venue.id));
    const missing = extras.filter((id) => !activeIds.has(id));

    if (missing.length > 0) {
      throw new AppError(
        404,
        'VENUE_NOT_FOUND',
        'Una o más sedes no existen o no están activas.',
      );
    }

    for (const venueId of extras) {
      await this.venues.assertManages(actorId, venueId);
    }

    return [establishmentId, ...extras];
  }

  /**
   * Sincroniza las sedes participantes de una competencia existente dentro de
   * la transacción del llamador, que ya tomó el candado de la competencia. La
   * primaria no se puede quitar; una sede con bloques de esta competencia
   * tampoco, porque borrarla dejaría partidos sin sede.
   */
  async syncVenues(
    tx: Prisma.TransactionClient,
    actorId: string,
    primaryId: string,
    competitionId: string,
    current: Array<{ establishmentId: string; isPrimary: boolean }>,
    requested: string[],
  ): Promise<void> {
    const nextIds = await this.resolveVenues(actorId, primaryId, requested);
    const currentIds = new Set(current.map((venue) => venue.establishmentId));
    const nextIdSet = new Set(nextIds);

    const removed = [...currentIds].filter((id) => !nextIdSet.has(id));
    const added = nextIds.filter((id) => !currentIds.has(id));

    if (removed.length > 0) {
      await this.requireRemovable(tx, actorId, competitionId, removed);

      // Solo las sedes participantes de ESTA competencia y no primarias: el
      // `competitionId` acota el borrado a las filas que se están editando.
      await tx.competitionVenue.deleteMany({
        where: {
          competitionId,
          establishmentId: { in: removed },
          isPrimary: false,
        },
      });
    }

    if (added.length > 0) {
      await tx.competitionVenue.createMany({
        data: added.map((establishmentId) => ({
          competitionId,
          establishmentId,
        })),
      });
    }
  }

  /** Una sede con bloques de esta competencia no se puede quitar. */
  private async requireRemovable(
    tx: Prisma.TransactionClient,
    actorId: string,
    competitionId: string,
    removed: string[],
  ): Promise<void> {
    for (const venueId of removed) {
      await this.venues.assertManages(actorId, venueId);
    }

    const scheduled = await tx.matchSchedule.count({
      where: {
        establishmentId: { in: removed },
        match: { competitionId },
      },
    });

    if (scheduled > 0) {
      throw new AppError(
        409,
        'VENUE_HAS_SCHEDULE',
        'La sede tiene partidos programados; reubícalos antes de quitarla de la competencia.',
      );
    }
  }
}
