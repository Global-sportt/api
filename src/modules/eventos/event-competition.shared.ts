import { Prisma } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import {
  CompetitionDto,
  CompetitionGroupDto,
  GroupParticipantDto,
  UpdateCompetitionDto,
} from './dto/competition.dto';

/**
 * Piezas compartidas por los servicios de competencias: `include` de Prisma,
 * mapeo a DTO y traducción de errores. Nada aquí habla con la base.
 */
export const COMPETITION_INCLUDE = {
  sport: true,
  venues: {
    select: {
      establishmentId: true,
      isPrimary: true,
      establishment: { select: { name: true, slug: true } },
    },
  },
} satisfies Prisma.CompetitionInclude;

export const GROUP_INCLUDE = {
  teams: { select: { id: true, name: true } },
  registrations: {
    select: {
      id: true,
      teamId: true,
      team: { select: { name: true } },
      user: {
        select: {
          email: true,
          profile: { select: { displayName: true } },
        },
      },
    },
  },
  matches: { select: { status: true } },
} satisfies Prisma.CompetitionGroupInclude;

export type CompetitionRecord = Prisma.CompetitionGetPayload<{
  include: typeof COMPETITION_INCLUDE;
}>;
export type GroupRecord = Prisma.CompetitionGroupGetPayload<{
  include: typeof GROUP_INCLUDE;
}>;

export function toCompetitionDto(
  competition: CompetitionRecord,
  myRegistration?: { status: string; teamId: string | null },
): CompetitionDto {
  return {
    id: competition.id,
    establishmentId: competition.establishmentId,
    sport: {
      id: competition.sport.id,
      code: competition.sport.code,
      name: competition.sport.name,
    },
    name: competition.name,
    modality: competition.modality,
    status: competition.status,
    visibility: competition.visibility,
    venues: [...competition.venues]
      .sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary))
      .map((venue) => ({
        establishmentId: venue.establishmentId,
        name: venue.establishment.name,
        slug: venue.establishment.slug,
        isPrimary: venue.isPrimary,
      })),
    registrationFeeMinor: competition.registrationFeeMinor.toString(),
    currency: competition.currency,
    tiebreakCriteria: competition.tiebreakCriteria,
    matchDurationMinutes: competition.matchDurationMinutes,
    phases: competition.phases,
    prize: competition.prize,
    rules: competition.rules,
    registrationClosesAt:
      competition.registrationClosesAt?.toISOString() ?? null,
    startsAt: competition.startsAt?.toISOString() ?? null,
    endsAt: competition.endsAt?.toISOString() ?? null,
    createdAt: competition.createdAt.toISOString(),
    updatedAt: competition.updatedAt.toISOString(),
    myRegistrationStatus:
      (myRegistration?.status as CompetitionDto['myRegistrationStatus']) ??
      null,
    myTeamId: myRegistration?.teamId ?? null,
  };
}

export function toGroupDto(group: GroupRecord): CompetitionGroupDto {
  const playedMatchesCount = group.matches.filter(
    (match) => match.status === 'played',
  ).length;
  const settledMatchesCount = group.matches.filter(
    (match) => match.status === 'played' || match.status === 'cancelled',
  ).length;

  const phaseStatus: CompetitionGroupDto['phaseStatus'] =
    group.matches.length === 0
      ? 'pending'
      : settledMatchesCount === group.matches.length
        ? 'completed'
        : playedMatchesCount > 0
          ? 'in_progress'
          : 'pending';

  const participants: GroupParticipantDto[] = [
    ...group.teams.map((team) => ({
      type: 'team' as const,
      id: team.id,
      name: team.name,
    })),
    ...group.registrations
      .filter((registration) => registration.teamId === null)
      .map((registration) => ({
        type: 'player' as const,
        id: registration.id,
        name:
          registration.user?.profile?.displayName ??
          registration.user?.email ??
          'Jugador',
      })),
  ].sort((a, b) => a.name.localeCompare(b.name, 'es'));

  return {
    id: group.id,
    competitionId: group.competitionId,
    name: group.name,
    phase: group.phase,
    teamsCount: group.teams.length,
    registrationsCount: group.registrations.length,
    matchesCount: group.matches.length,
    playedMatchesCount,
    phaseStatus,
    participants,
    createdAt: group.createdAt.toISOString(),
  };
}

/**
 * `null` explícito en el costo de inscripción: ni `@IsOptional` ni el que
 * inyecta `PartialType` en el `PATCH` lo rechazan, así que `BigInt(null)`
 * reventaría con 500. Se corta antes con 400; el contrato del `PATCH` no
 * cambia: omitido es «no tocar» y `0` sigue siendo un costo válido.
 */
export function assertRegistrationFee(value: number | null | undefined): void {
  if (value !== null) return;

  throw new AppError(
    400,
    'INVALID_REGISTRATION_FEE',
    'El costo de inscripción no puede ser nulo; omítelo para no cambiarlo.',
  );
}

/**
 * Campos escalares del `PATCH` de competencia. Las sedes se resuelven aparte
 * porque exigen permisos por sede.
 */
export function competitionUpdateData(
  dto: UpdateCompetitionDto,
): Prisma.CompetitionUpdateInput {
  assertRegistrationFee(dto.registrationFeeMinor);

  const data: Prisma.CompetitionUpdateInput = {};
  if (dto.name !== undefined) data.name = dto.name;
  if (dto.sportId !== undefined) data.sport = { connect: { id: dto.sportId } };
  if (dto.modality !== undefined) data.modality = dto.modality;
  if (dto.status !== undefined) data.status = dto.status;
  if (dto.visibility !== undefined) data.visibility = dto.visibility;
  if (dto.registrationFeeMinor !== undefined) {
    data.registrationFeeMinor = BigInt(dto.registrationFeeMinor);
  }
  if (dto.currency !== undefined) data.currency = dto.currency;
  if (dto.tiebreakCriteria !== undefined) {
    data.tiebreakCriteria = dto.tiebreakCriteria;
  }
  if (dto.matchDurationMinutes !== undefined) {
    data.matchDurationMinutes = dto.matchDurationMinutes;
  }
  if (dto.phases !== undefined) data.phases = dto.phases;
  if (dto.prize !== undefined) data.prize = dto.prize;
  if (dto.rules !== undefined) data.rules = dto.rules;
  if (dto.registrationClosesAt !== undefined) {
    data.registrationClosesAt = toDate(dto.registrationClosesAt);
  }
  if (dto.startsAt !== undefined) data.startsAt = toDate(dto.startsAt);
  if (dto.endsAt !== undefined) data.endsAt = toDate(dto.endsAt);
  return data;
}

export function toDate(value?: string | null): Date | null {
  if (!value) return null;
  return new Date(value);
}

export function uniqueIds(values?: string[]): string[] {
  return [...new Set(values ?? [])];
}

/**
 * Un `null` explícito no es "campo ausente": `@IsOptional` deja pasar `null` y
 * la escritura llegaría a Prisma con una columna obligatoria en nulo (500). El
 * grupo se rechaza con 400 nombrando el campo.
 */
export function assertGroupField(
  value: string | null | undefined,
  field: 'name' | 'phase',
): void {
  if (value === undefined) return;
  if (value !== null && value.trim() !== '') return;

  throw new AppError(
    400,
    field === 'name' ? 'INVALID_GROUP_NAME' : 'INVALID_GROUP_PHASE',
    field === 'name'
      ? 'El nombre del grupo no puede ser nulo ni vacío.'
      : 'La fase del grupo no puede ser nula ni vacía.',
  );
}

export function competitionNotFound(): AppError {
  return new AppError(
    404,
    'COMPETITION_NOT_FOUND',
    'La competencia no existe en la sede.',
  );
}

export function groupNotFound(): AppError {
  return new AppError(
    404,
    'GROUP_NOT_FOUND',
    'El grupo no existe en la competencia.',
  );
}

/** Traduce la violación de unicidad de Prisma al 409 de negocio. */
export function translateUnique(
  error: unknown,
  input: { code: string; message: string },
): unknown {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  ) {
    return new AppError(409, input.code, input.message);
  }

  return error;
}
