import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  BookingStatus,
  MatchStatus,
  PaymentMethod,
  Prisma,
  SpaceStatus,
} from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/prisma/prisma.service';
import {
  isExclusionViolation,
  isUniqueViolation,
} from '@/modules/bookings/booking-errors';
import {
  CreateScheduleBlockDto,
  ListCalendarQueryDto,
  ScheduleBlockDto,
  ScheduleConflictDto,
  UpdateScheduleBlockDto,
} from './dto/schedule.dto';
import { EventVenueAccessService } from './event-venue-access.service';
import { lockCompetition } from './event-locks';
import { competitionScope } from './event-venue-scope';

/** Estados de reserva que ocupan la cancha (los mismos de `bookings_no_overlap`). */
const ACTIVE_BOOKING_STATUSES: BookingStatus[] = [
  BookingStatus.pending_payment,
  BookingStatus.confirmed,
  BookingStatus.checked_in,
];

const MAX_BLOCK_MINUTES = 12 * 60;

const PARTICIPANT_SELECT = {
  team: { select: { name: true } },
  user: {
    select: {
      email: true,
      profile: { select: { displayName: true } },
    },
  },
} satisfies Prisma.RegistrationSelect;

const SCHEDULE_INCLUDE = {
  establishment: { select: { id: true, name: true, slug: true } },
  space: { select: { id: true, name: true } },
  match: {
    select: {
      id: true,
      competitionId: true,
      status: true,
      homeRegistration: { select: PARTICIPANT_SELECT },
      awayRegistration: { select: PARTICIPANT_SELECT },
    },
  },
} satisfies Prisma.MatchScheduleInclude;

const CONFLICT_SELECT = {
  id: true,
  publicCode: true,
  startsAt: true,
  endsAt: true,
  matchSchedule: { select: { matchId: true } },
} satisfies Prisma.BookingSelect;

type BlockRecord = Prisma.MatchScheduleGetPayload<{
  include: typeof SCHEDULE_INCLUDE;
}>;
type ConflictRecord = Prisma.BookingGetPayload<{ select: typeof CONFLICT_SELECT }>;
type CompetitionWindow = {
  id: string;
  establishmentId: string;
  currency: string;
  startsAt: Date | null;
  endsAt: Date | null;
  venues: Array<{ establishmentId: string }>;
};

/**
 * Calendario de partidos: bloquea la cancha reservándola de verdad.
 *
 * El bloque (`MatchSchedule`) y la reserva (`Booking`) se escriben en la misma
 * transacción. El no-cruce no se decide aquí con una consulta y luego un
 * insert: lo impone la restricción GiST `bookings_no_overlap` de `bookings`, así
 * que dos peticiones concurrentes no pueden ganar la misma franja. La consulta
 * previa solo existe para devolver el detalle del conflicto antes del insert; si
 * la carrera la gana otra transacción, el SQLSTATE `23P01` se traduce al mismo
 * 409 `SCHEDULE_CONFLICT`.
 *
 * Una competencia puede jugarse en varias sedes: el bloque elige la sede y el
 * servicio exige que el actor la gestione (`EventVenueAccessService`), no solo
 * la sede dueña de la ruta.
 */
@Injectable()
export class EventScheduleService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly venues: EventVenueAccessService,
  ) {}

  async create(
    actorId: string,
    establishmentId: string,
    competitionId: string,
    matchId: string,
    dto: CreateScheduleBlockDto,
  ): Promise<ScheduleBlockDto> {
    const competition = await this.loadCompetition(establishmentId, competitionId);

    if (!competition.venues.some((venue) => venue.establishmentId === dto.establishmentId)) {
      throw venueNotInCompetition();
    }

    await this.venues.assertManages(actorId, dto.establishmentId);
    await this.requireSchedulableMatch(competitionId, matchId);

    const startsAt = new Date(dto.startsAt);
    const endsAt = new Date(dto.endsAt);
    assertBlockWindow(startsAt, endsAt, competition);
    await this.requireActiveSpace(dto.establishmentId, dto.spaceId);

    const overlap = await this.findOverlap(dto.spaceId, startsAt, endsAt);
    if (overlap) {
      throw buildConflictError(dto.spaceId, startsAt, endsAt, overlap);
    }

    try {
      const block = await this.prisma.$transaction(async (tx) => {
        // La participación se revalida dentro del candado de la competencia:
        // `updateVenues` la quita en esa misma sección crítica, así que no
        // puede quedar un bloque en una sede que dejó de participar.
        await lockCompetition(tx, competitionId);
        if (!(await this.venueParticipates(tx, competitionId, dto.establishmentId))) {
          throw venueNotInCompetition();
        }

        const booking = await tx.booking.create({
          data: {
            publicCode: generateBlockPublicCode(),
            establishmentId: dto.establishmentId,
            spaceId: dto.spaceId,
            playerId: actorId,
            createdByUserId: actorId,
            startsAt,
            endsAt,
            // Un bloque no se cobra: la reserva existe para ocupar la cancha y
            // quedar bajo la restricción de solapamiento.
            status: BookingStatus.confirmed,
            paymentMethod: PaymentMethod.cash,
            totalMinor: 0n,
            currency: competition.currency,
          },
          select: { id: true },
        });

        return tx.matchSchedule.create({
          data: {
            matchId,
            establishmentId: dto.establishmentId,
            spaceId: dto.spaceId,
            bookingId: booking.id,
            startsAt,
            endsAt,
          },
          include: SCHEDULE_INCLUDE,
        });
      });

      return toBlockDto(block);
    } catch (error) {
      throw await this.translateScheduleError(
        error,
        dto.spaceId,
        startsAt,
        endsAt,
        matchId,
      );
    }
  }

  async update(
    actorId: string,
    establishmentId: string,
    competitionId: string,
    blockId: string,
    dto: UpdateScheduleBlockDto,
  ): Promise<ScheduleBlockDto> {
    const block = await this.loadBlock(establishmentId, competitionId, blockId);
    await this.venues.assertManages(actorId, block.establishmentId);

    if (dto.spaceId === undefined && dto.startsAt === undefined && dto.endsAt === undefined) {
      throw new AppError(
        400,
        'EMPTY_SCHEDULE_UPDATE',
        'Envía al menos la cancha, el inicio o el fin del bloque.',
      );
    }

    const competition = await this.loadCompetition(establishmentId, competitionId);
    const startsAt = dto.startsAt ? new Date(dto.startsAt) : block.startsAt;
    const endsAt = dto.endsAt ? new Date(dto.endsAt) : block.endsAt;
    assertBlockWindow(startsAt, endsAt, competition);

    const spaceId = dto.spaceId ?? block.spaceId;
    if (dto.spaceId !== undefined) {
      await this.requireActiveSpace(block.establishmentId, dto.spaceId);
    }

    const overlap = await this.findOverlap(
      spaceId,
      startsAt,
      endsAt,
      block.bookingId,
    );
    if (overlap) {
      throw buildConflictError(spaceId, startsAt, endsAt, overlap);
    }

    try {
      const updated = await this.prisma.$transaction(async (tx) => {
        await tx.booking.update({
          where: { id: block.bookingId },
          data: { spaceId, startsAt, endsAt },
        });

        return tx.matchSchedule.update({
          where: { id: block.id },
          data: { spaceId, startsAt, endsAt },
          include: SCHEDULE_INCLUDE,
        });
      });

      return toBlockDto(updated);
    } catch (error) {
      throw await this.translateScheduleError(
        error,
        spaceId,
        startsAt,
        endsAt,
        block.matchId,
      );
    }
  }

  async remove(
    actorId: string,
    establishmentId: string,
    competitionId: string,
    blockId: string,
  ): Promise<void> {
    const block = await this.loadBlock(establishmentId, competitionId, blockId);
    await this.venues.assertManages(actorId, block.establishmentId);

    await this.prisma.$transaction([
      this.prisma.matchSchedule.delete({ where: { id: block.id } }),
      this.prisma.booking.delete({ where: { id: block.bookingId } }),
    ]);
  }

  /** Calendario de una competencia (todas sus sedes). */
  async listForCompetition(
    actorId: string,
    establishmentId: string,
    competitionId: string,
    query: ListCalendarQueryDto,
  ): Promise<ScheduleBlockDto[]> {
    await this.venues.assertManages(actorId, establishmentId);
    await this.loadCompetition(establishmentId, competitionId);

    return this.list({ match: { is: { competitionId } } }, query);
  }

  /** Calendario de la sede: todos los bloques que se juegan en ella. */
  async listForEstablishment(
    actorId: string,
    establishmentId: string,
    query: ListCalendarQueryDto,
  ): Promise<ScheduleBlockDto[]> {
    await this.venues.assertManages(actorId, establishmentId);

    return this.list({ establishmentId }, query);
  }

  private async list(
    scope: Prisma.MatchScheduleWhereInput,
    query: ListCalendarQueryDto,
  ): Promise<ScheduleBlockDto[]> {
    const from = query.from ? new Date(query.from) : null;
    const to = query.to ? new Date(query.to) : null;

    if (from && to && from.getTime() >= to.getTime()) {
      throw new AppError(
        400,
        'INVALID_CALENDAR_RANGE',
        'El inicio del rango debe ser anterior al fin.',
      );
    }

    const blocks = await this.prisma.matchSchedule.findMany({
      where: {
        ...scope,
        ...(query.spaceId ? { spaceId: query.spaceId } : {}),
        ...(from ? { endsAt: { gte: from } } : {}),
        ...(to ? { startsAt: { lte: to } } : {}),
      },
      include: SCHEDULE_INCLUDE,
      orderBy: [{ startsAt: 'asc' }],
    });

    return blocks.map((block) => toBlockDto(block));
  }

  private async loadCompetition(
    establishmentId: string,
    competitionId: string,
  ): Promise<CompetitionWindow> {
    const competition = await this.prisma.competition.findFirst({
      where: { id: competitionId, ...competitionScope(establishmentId) },
      select: {
        id: true,
        establishmentId: true,
        currency: true,
        startsAt: true,
        endsAt: true,
        venues: { select: { establishmentId: true } },
      },
    });

    if (!competition) {
      throw new AppError(
        404,
        'COMPETITION_NOT_FOUND',
        'La competencia no existe en la sede.',
      );
    }

    return competition;
  }

  private async venueParticipates(
    tx: Prisma.TransactionClient,
    competitionId: string,
    establishmentId: string,
  ): Promise<boolean> {
    const venue = await tx.competitionVenue.findFirst({
      where: { competitionId, establishmentId },
      select: { establishmentId: true },
    });

    return venue !== null;
  }

  private async requireSchedulableMatch(
    competitionId: string,
    matchId: string,
  ): Promise<void> {
    const match = await this.prisma.match.findFirst({
      where: { id: matchId, competitionId },
      select: { id: true, status: true, matchSchedule: { select: { id: true } } },
    });

    if (!match) {
      throw new AppError(
        404,
        'MATCH_NOT_FOUND',
        'El partido no existe en la competencia.',
      );
    }

    if (match.status === MatchStatus.cancelled) {
      throw new AppError(
        409,
        'MATCH_CANCELLED',
        'El partido está cancelado y no se puede programar.',
      );
    }

    if (match.matchSchedule) {
      throw new AppError(
        409,
        'MATCH_ALREADY_SCHEDULED',
        'El partido ya tiene un bloque; reprograma el existente.',
      );
    }
  }

  private async requireActiveSpace(
    establishmentId: string,
    spaceId: string,
  ): Promise<void> {
    const space = await this.prisma.space.findFirst({
      where: { id: spaceId, establishmentId },
      select: { id: true, status: true },
    });

    if (!space) {
      throw new AppError(
        404,
        'SPACE_NOT_FOUND',
        'La cancha no existe en la sede indicada.',
      );
    }

    if (space.status !== SpaceStatus.active) {
      throw new AppError(
        409,
        'SPACE_INACTIVE',
        'La cancha no está activa y no se puede programar.',
      );
    }
  }

  private findOverlap(
    spaceId: string,
    startsAt: Date,
    endsAt: Date,
    excludeBookingId?: string,
  ): Promise<ConflictRecord | null> {
    return this.prisma.booking.findFirst({
      where: {
        spaceId,
        status: { in: ACTIVE_BOOKING_STATUSES },
        // Rangos semiabiertos: `lt`/`gt` dejan convivir 10–11 con 11–12.
        startsAt: { lt: endsAt },
        endsAt: { gt: startsAt },
        ...(excludeBookingId ? { id: { not: excludeBookingId } } : {}),
      },
      select: CONFLICT_SELECT,
      orderBy: { startsAt: 'asc' },
    });
  }

  private async translateScheduleError(
    error: unknown,
    spaceId: string,
    startsAt: Date,
    endsAt: Date,
    matchId: string,
  ): Promise<unknown> {
    if (isExclusionViolation(error)) {
      const overlap = await this.findOverlap(spaceId, startsAt, endsAt);
      return buildConflictError(spaceId, startsAt, endsAt, overlap);
    }

    if (isUniqueViolation(error)) {
      const scheduled = await this.prisma.matchSchedule.findUnique({
        where: { matchId },
        select: { id: true },
      });

      if (scheduled) {
        return new AppError(
          409,
          'MATCH_ALREADY_SCHEDULED',
          'El partido ya tiene un bloque; reprograma el existente.',
        );
      }
    }

    return error;
  }

  private async loadBlock(
    establishmentId: string,
    competitionId: string,
    blockId: string,
  ): Promise<BlockRecord> {
    const block = await this.prisma.matchSchedule.findFirst({
      where: {
        id: blockId,
        match: {
          is: {
            competitionId,
            competition: { is: competitionScope(establishmentId) },
          },
        },
      },
      include: SCHEDULE_INCLUDE,
    });

    if (!block) {
      throw new AppError(
        404,
        'SCHEDULE_NOT_FOUND',
        'El bloque no existe en la competencia.',
      );
    }

    return block;
  }

}

/**
 * Ventana del bloque: rango válido, máximo 12 horas y dentro de las fechas de
 * la competencia.
 */
function assertBlockWindow(
  startsAt: Date,
  endsAt: Date,
  competition: CompetitionWindow,
): void {
  const minutes = (endsAt.getTime() - startsAt.getTime()) / 60_000;

  if (!Number.isFinite(minutes) || minutes <= 0) {
    throw new AppError(
      400,
      'INVALID_SCHEDULE_RANGE',
      'El fin del bloque debe ser posterior al inicio.',
    );
  }

  if (minutes > MAX_BLOCK_MINUTES) {
    throw new AppError(
      400,
      'INVALID_SCHEDULE_RANGE',
      'Un bloque no puede durar más de 12 horas.',
    );
  }

  if (
    competition.startsAt &&
    startsAt.getTime() < competition.startsAt.getTime()
  ) {
    throw new AppError(
      400,
      'SCHEDULE_OUTSIDE_COMPETITION',
      'El bloque empieza antes del inicio de la competencia.',
    );
  }

  if (competition.endsAt && endsAt.getTime() > competition.endsAt.getTime()) {
    throw new AppError(
      400,
      'SCHEDULE_OUTSIDE_COMPETITION',
      'El bloque termina después del fin de la competencia.',
    );
  }
}

/** La sede pedida no figura entre las participantes de la competencia. */
function venueNotInCompetition(): AppError {
  return new AppError(
    400,
    'VENUE_NOT_IN_COMPETITION',
    'La sede indicada no participa en la competencia.',
  );
}

/** 409 con el detalle de la reserva que ocupa la franja. */
function buildConflictError(
  spaceId: string,
  startsAt: Date,
  endsAt: Date,
  conflict: ConflictRecord | null,
): AppError {
  const details: ScheduleConflictDto = {
    spaceId,
    startsAt: startsAt.toISOString(),
    endsAt: endsAt.toISOString(),
    occupiedBy: conflict?.matchSchedule ? 'match' : 'booking',
    occupyingBookingId: conflict?.id ?? null,
    occupyingMatchId: conflict?.matchSchedule?.matchId ?? null,
    occupyingStartsAt: conflict?.startsAt.toISOString() ?? null,
    occupyingEndsAt: conflict?.endsAt.toISOString() ?? null,
    occupyingPublicCode: conflict?.publicCode ?? null,
  };

  return new AppError(
    409,
    'SCHEDULE_CONFLICT',
    'La cancha ya está ocupada en esa franja.',
    details,
  );
}

function toBlockDto(block: BlockRecord): ScheduleBlockDto {
  return {
    id: block.id,
    competitionId: block.match.competitionId,
    match: {
      id: block.match.id,
      status: block.match.status,
      homeName: participantLabel(block.match.homeRegistration),
      awayName: participantLabel(block.match.awayRegistration),
    },
    establishment: block.establishment,
    space: block.space,
    startsAt: block.startsAt.toISOString(),
    endsAt: block.endsAt.toISOString(),
    bookingId: block.bookingId,
    durationMinutes: Math.round(
      (block.endsAt.getTime() - block.startsAt.getTime()) / 60_000,
    ),
  };
}

function participantLabel(
  registration: Prisma.RegistrationGetPayload<{
    select: typeof PARTICIPANT_SELECT;
  }>,
): string {
  return (
    registration.team?.name ??
    registration.user?.profile?.displayName ??
    registration.user?.email ??
    'Participante'
  );
}

function generateBlockPublicCode(): string {
  return `EV${randomBytes(9).toString('hex').toUpperCase()}`;
}
