// Spec agregado de los DTO de `eventos`: valida en un sólo lugar las reglas de
// `competition.dto.ts`, `competition-group.dto.ts`, `notification.dto.ts`,
// `match.dto.ts`, `team.dto.ts`, `registration.dto.ts` y `standings.dto.ts`.

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CompetitionModality, TeamVisibility } from '@prisma/client';
import {
  CreateCompetitionDto,
  PlayerCompetitionsQueryDto,
  UpdateCompetitionDto,
} from '@/modules/eventos/dto/competition.dto';
import {
  AssignGroupDto,
  CreateCompetitionGroupDto,
  UpdateCompetitionGroupDto,
} from '@/modules/eventos/dto/competition-group.dto';
import {
  ListEventNotificationsQueryDto,
} from '@/modules/eventos/dto/notification.dto';
import {
  CreateMatchDto,
  RegisterMatchResultDto,
} from '@/modules/eventos/dto/match.dto';
import {
  CreateTeamDto,
  ResolveJoinRequestDto,
} from '@/modules/eventos/dto/team.dto';
import {
  CreateIndividualRegistrationDto,
  UpdateRegistrationStatusDto,
} from '@/modules/eventos/dto/registration.dto';
import { StandingsQueryDto } from '@/modules/eventos/dto/standings.dto';
import { COMPETITION_NAME, GROUP_B_NAME, TEAM_NAME, UUID_1111, UUID_2222 } from '../mocks/event-fixtures';


const SPORT_ID = UUID_1111;
const UUID = UUID_2222;

async function errorsFor<T extends object>(
  type: new () => T,
  payload: Record<string, unknown>,
): Promise<string[]> {
  const instance = plainToInstance(type, payload);
  const errors = await validate(instance, {
    whitelist: true,
    forbidNonWhitelisted: false,
  });

  return errors.map((error) => error.property);
}

describe('DTOs de eventos', () => {
  it('acepta una competencia mínima válida', async () => {
    expect(
      await errorsFor(CreateCompetitionDto, {
        name: COMPETITION_NAME,
        sportId: SPORT_ID,
        modality: CompetitionModality.teams,
      }),
    ).toEqual([]);
  });

  it('rechaza UUID inválido, costo negativo, moneda y date mal formados', async () => {
    const errors = await errorsFor(CreateCompetitionDto, {
      name: COMPETITION_NAME,
      sportId: 'no-uuid',
      modality: CompetitionModality.teams,
      registrationFeeMinor: -1,
      currency: 'peso',
      startsAt: 'mañana',
    });

    expect(errors).toEqual(
      expect.arrayContaining(['sportId', 'registrationFeeMinor', 'currency', 'startsAt']),
    );
  });

  it('rechaza más de 5 criterios de desempate y más de 10 fases', async () => {
    const errors = await errorsFor(CreateCompetitionDto, {
      name: COMPETITION_NAME,
      sportId: SPORT_ID,
      modality: CompetitionModality.teams,
      tiebreakCriteria: ['a', 'b', 'c', 'd', 'e', 'f'],
      phases: ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11'],
    });

    expect(errors).toEqual(
      expect.arrayContaining(['tiebreakCriteria', 'phases']),
    );
  });

  it('acepta un update vacío y campos parciales válidos', async () => {
    expect(await errorsFor(UpdateCompetitionDto, {})).toEqual([]);
    expect(
      await errorsFor(UpdateCompetitionDto, {
        status: 'published',
        matchDurationMinutes: 60,
      }),
    ).toEqual([]);
  });

  it('valida el grupo y la asignación', async () => {
    expect(await errorsFor(CreateCompetitionGroupDto, { name: 'A' })).toEqual([]);
    expect(await errorsFor(CreateCompetitionGroupDto, { name: '' })).toEqual([
      'name',
    ]);
    expect(await errorsFor(UpdateCompetitionGroupDto, {})).toEqual([]);
    expect(
      await errorsFor(UpdateCompetitionGroupDto, { name: GROUP_B_NAME }),
    ).toEqual([]);
    expect(
      await errorsFor(UpdateCompetitionGroupDto, { phase: '' }),
    ).toEqual(['phase']);
    expect(
      await errorsFor(AssignGroupDto, { teamIds: ['no-uuid'] }),
    ).toEqual(['teamIds']);
  });

  it('valida la query de notificaciones', async () => {
    expect(
      await errorsFor(ListEventNotificationsQueryDto, {
        unreadOnly: 'true',
        limit: 10,
      }),
    ).toEqual([]);
    expect(
      await errorsFor(ListEventNotificationsQueryDto, { unreadOnly: 'quizas' }),
    ).toEqual(['unreadOnly']);
    expect(
      await errorsFor(ListEventNotificationsQueryDto, { limit: 0 }),
    ).toEqual(['limit']);
  });

  it('valida el equipo y la resolución de solicitud', async () => {
    expect(
      await errorsFor(CreateTeamDto, { name: TEAM_NAME }),
    ).toEqual([]);
    expect(
      await errorsFor(CreateTeamDto, {
        name: 'A',
        visibility: TeamVisibility.public,
      }),
    ).toEqual(['name']);
    expect(
      await errorsFor(ResolveJoinRequestDto, { status: 'pending' }),
    ).toEqual([]);
    expect(
      await errorsFor(ResolveJoinRequestDto, { status: 'quizas' }),
    ).toEqual(['status']);
  });

  it('valida el partido y el marcador', async () => {
    expect(
      await errorsFor(CreateMatchDto, {
        homeRegistrationId: UUID,
        awayRegistrationId: UUID,
      }),
    ).toEqual([]);
    expect(
      await errorsFor(CreateMatchDto, {
        homeRegistrationId: 'x',
        awayRegistrationId: UUID,
      }),
    ).toEqual(['homeRegistrationId']);
    expect(
      await errorsFor(RegisterMatchResultDto, {
        homeScore: -1,
        awayScore: 100,
      }),
    ).toEqual(expect.arrayContaining(['homeScore', 'awayScore']));
    expect(
      await errorsFor(RegisterMatchResultDto, {
        homeScore: 2,
        awayScore: 1,
        homeGames: 6,
      }),
    ).toEqual([]);
  });

  it('valida la inscripción individual y el estado', async () => {
    expect(await errorsFor(CreateIndividualRegistrationDto, {})).toEqual([]);
    expect(
      await errorsFor(CreateIndividualRegistrationDto, { userId: 'x' }),
    ).toEqual(['userId']);
    expect(
      await errorsFor(UpdateRegistrationStatusDto, { status: 'confirmed' }),
    ).toEqual([]);
    expect(
      await errorsFor(UpdateRegistrationStatusDto, { status: 'pending' }),
    ).toEqual(['status']);
  });

  it('valida las queries de competencias y tabla', async () => {
    expect(
      await errorsFor(PlayerCompetitionsQueryDto, {
        establishmentId: SPORT_ID,
      }),
    ).toEqual([]);
    expect(
      await errorsFor(PlayerCompetitionsQueryDto, { establishmentId: 'x' }),
    ).toEqual(['establishmentId']);
    expect(
      await errorsFor(StandingsQueryDto, { groupId: 'x', phase: 'final' }),
    ).toEqual(['groupId']);
    expect(await errorsFor(StandingsQueryDto, { phase: 'final' })).toEqual([]);
  });
});
