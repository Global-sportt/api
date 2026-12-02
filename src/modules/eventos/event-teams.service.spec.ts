import {
  JoinRequestStatus,
  TeamMemberRole,
  TeamVisibility,
} from '@prisma/client';
import type { PrismaService } from '@/prisma/prisma.service';
import { EventRegistrationsService } from './event-registrations.service';
import { EventTeamsService } from './event-teams.service';

const COMPETITION_ID = '11111111-1111-4111-8111-111111111111';
const TEAM_ID = '22222222-2222-4222-8222-222222222222';
const LEADER_ID = '33333333-3333-4333-8333-333333333333';
const ACTOR_ID = '44444444-4444-4444-8444-444444444444';
const REQUEST_ID = '55555555-5555-4555-8555-555555555555';
const NOW = new Date('2026-12-02T12:00:00.000Z');

function teamRow(overrides: Record<string, unknown> = {}) {
  return {
    id: TEAM_ID,
    competitionId: COMPETITION_ID,
    name: 'Los Cóndores',
    leaderId: LEADER_ID,
    visibility: TeamVisibility.public,
    groupId: null,
    createdAt: NOW,
    updatedAt: NOW,
    _count: { members: 1 },
    ...overrides,
  };
}

interface TeamsPrismaMock {
  competition: { findUnique: jest.Mock };
  team: {
    create: jest.Mock;
    findFirst: jest.Mock;
    findUnique: jest.Mock;
    findUniqueOrThrow: jest.Mock;
    findMany: jest.Mock;
  };
  teamMember: { create: jest.Mock; findUnique: jest.Mock; upsert: jest.Mock };
  teamJoinRequest: {
    upsert: jest.Mock;
    findMany: jest.Mock;
    findFirst: jest.Mock;
    update: jest.Mock;
  };
  $transaction: jest.Mock;
}

function buildService() {
  const prisma: TeamsPrismaMock = {
    competition: { findUnique: jest.fn() },
    team: {
      create: jest.fn(),
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      findMany: jest.fn(),
    },
    teamMember: { create: jest.fn(), findUnique: jest.fn(), upsert: jest.fn() },
    teamJoinRequest: {
      upsert: jest.fn(),
      findMany: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
    },
    $transaction: jest.fn(async (operations: unknown): Promise<unknown> => {
      if (typeof operations === 'function') {
        return (operations as (tx: unknown) => unknown)(prisma);
      }
      return Promise.all(operations as Promise<unknown>[]);
    }),
  };

  const registrations = {
    loadCompetition: jest.fn(),
    assertRegistrationOpen: jest.fn(),
    createForTeam: jest.fn(),
  };

  return {
    service: new EventTeamsService(
      prisma as unknown as PrismaService,
      registrations as unknown as EventRegistrationsService,
    ),
    prisma,
    registrations,
  };
}

describe('EventTeamsService', () => {
  describe('create', () => {
    it('rechaza una competencia individual', async () => {
      const { service, registrations } = buildService();
      registrations.loadCompetition.mockResolvedValue({
        id: COMPETITION_ID,
        modality: 'individual',
      });

      await expect(
        service.create(ACTOR_ID, COMPETITION_ID, { name: 'Equipo' }),
      ).rejects.toMatchObject({
        code: 'TEAM_COMPETITION_REQUIRED',
        status: 409,
      });
    });

    it('rechaza un nombre repetido en la competencia', async () => {
      const { service, prisma, registrations } = buildService();
      registrations.loadCompetition.mockResolvedValue({
        id: COMPETITION_ID,
        modality: 'teams',
      });
      prisma.team.findFirst.mockResolvedValue({ id: TEAM_ID });

      await expect(
        service.create(ACTOR_ID, COMPETITION_ID, { name: 'Los Cóndores' }),
      ).rejects.toMatchObject({ code: 'TEAM_NAME_TAKEN', status: 409 });
    });

    it('crea equipo, líder e inscripción en una sola transacción', async () => {
      const { service, prisma, registrations } = buildService();
      const competition = {
        id: COMPETITION_ID,
        modality: 'teams',
        registrationFeeMinor: 50000n,
        currency: 'COP',
        status: 'published',
        registrationClosesAt: null,
      };
      registrations.loadCompetition.mockResolvedValue(competition);
      prisma.team.findFirst.mockResolvedValue(null);
      prisma.team.create.mockResolvedValue({ id: TEAM_ID });
      prisma.team.findUniqueOrThrow.mockResolvedValue(teamRow());
      registrations.createForTeam.mockResolvedValue({
        id: 'registration-1',
        status: 'pending_payment',
      });

      const result = await service.create(ACTOR_ID, COMPETITION_ID, {
        name: 'Los Cóndores',
      });

      expect(prisma.team.create).toHaveBeenCalledWith({
        data: {
          competitionId: COMPETITION_ID,
          name: 'Los Cóndores',
          leaderId: ACTOR_ID,
          visibility: TeamVisibility.public,
        },
        select: { id: true },
      });
      expect(prisma.teamMember.create).toHaveBeenCalledWith({
        data: {
          teamId: TEAM_ID,
          userId: ACTOR_ID,
          role: TeamMemberRole.leader,
        },
      });
      expect(registrations.createForTeam).toHaveBeenCalledWith(
        prisma,
        competition,
        TEAM_ID,
      );
      expect(result.team.memberCount).toBe(1);
      expect(result.registration).toEqual({
        id: 'registration-1',
        status: 'pending_payment',
      });
    });
  });

  describe('join', () => {
    it('agrega directamente a un equipo público', async () => {
      const { service, prisma, registrations } = buildService();
      prisma.team.findUnique.mockResolvedValue({
        id: TEAM_ID,
        visibility: TeamVisibility.public,
        competition: { status: 'published', registrationClosesAt: null },
      });
      prisma.teamMember.findUnique.mockResolvedValue(null);
      prisma.teamMember.create.mockResolvedValue({});

      const result = await service.join(ACTOR_ID, TEAM_ID);

      expect(registrations.assertRegistrationOpen).toHaveBeenCalled();
      expect(prisma.teamMember.create).toHaveBeenCalledWith({
        data: {
          teamId: TEAM_ID,
          userId: ACTOR_ID,
          role: TeamMemberRole.member,
        },
      });
      expect(result).toEqual({ teamId: TEAM_ID, status: 'joined', requestId: null });
    });

    it('crea una solicitud pendiente para un equipo privado', async () => {
      const { service, prisma } = buildService();
      prisma.team.findUnique.mockResolvedValue({
        id: TEAM_ID,
        visibility: TeamVisibility.private,
        competition: { status: 'published', registrationClosesAt: null },
      });
      prisma.teamMember.findUnique.mockResolvedValue(null);
      prisma.teamJoinRequest.upsert.mockResolvedValue({ id: REQUEST_ID });

      const result = await service.join(ACTOR_ID, TEAM_ID);

      expect(prisma.teamJoinRequest.upsert).toHaveBeenCalledWith({
        where: { teamId_userId: { teamId: TEAM_ID, userId: ACTOR_ID } },
        create: {
          teamId: TEAM_ID,
          userId: ACTOR_ID,
          status: JoinRequestStatus.pending,
        },
        update: {
          status: JoinRequestStatus.pending,
          resolvedAt: null,
          resolvedByUserId: null,
        },
      });
      expect(result).toEqual({
        teamId: TEAM_ID,
        status: 'requested',
        requestId: REQUEST_ID,
      });
    });

    it('rechaza a quien ya es integrante', async () => {
      const { service, prisma } = buildService();
      prisma.team.findUnique.mockResolvedValue({
        id: TEAM_ID,
        visibility: TeamVisibility.public,
        competition: { status: 'published', registrationClosesAt: null },
      });
      prisma.teamMember.findUnique.mockResolvedValue({ userId: ACTOR_ID });

      await expect(service.join(ACTOR_ID, TEAM_ID)).rejects.toMatchObject({
        code: 'ALREADY_TEAM_MEMBER',
        status: 409,
      });
    });

    it('responde 404 si el equipo no existe', async () => {
      const { service, prisma } = buildService();
      prisma.team.findUnique.mockResolvedValue(null);

      await expect(service.join(ACTOR_ID, TEAM_ID)).rejects.toMatchObject({
        code: 'TEAM_NOT_FOUND',
        status: 404,
      });
    });
  });

  describe('solicitudes', () => {
    it('solo el líder puede listarlas', async () => {
      const { service, prisma } = buildService();
      prisma.team.findUnique.mockResolvedValue({ leaderId: LEADER_ID });

      await expect(
        service.listJoinRequests(ACTOR_ID, TEAM_ID),
      ).rejects.toMatchObject({ code: 'TEAM_LEADER_REQUIRED', status: 403 });
    });

    it('lista las solicitudes pendientes del líder', async () => {
      const { service, prisma } = buildService();
      prisma.team.findUnique.mockResolvedValue({ leaderId: LEADER_ID });
      prisma.teamJoinRequest.findMany.mockResolvedValue([
        {
          id: REQUEST_ID,
          teamId: TEAM_ID,
          userId: ACTOR_ID,
          status: JoinRequestStatus.pending,
          createdAt: NOW,
          resolvedAt: null,
        },
      ]);

      const result = await service.listJoinRequests(LEADER_ID, TEAM_ID);

      expect(prisma.teamJoinRequest.findMany).toHaveBeenCalledWith({
        where: { teamId: TEAM_ID, status: JoinRequestStatus.pending },
        orderBy: { createdAt: 'asc' },
      });
      expect(result).toHaveLength(1);
    });

    it('aprueba la solicitud y agrega al integrante', async () => {
      const { service, prisma } = buildService();
      prisma.team.findUnique.mockResolvedValue({ leaderId: LEADER_ID });
      prisma.teamJoinRequest.findFirst.mockResolvedValue({
        id: REQUEST_ID,
        userId: ACTOR_ID,
        status: JoinRequestStatus.pending,
      });
      prisma.teamJoinRequest.update.mockResolvedValue({
        id: REQUEST_ID,
        teamId: TEAM_ID,
        userId: ACTOR_ID,
        status: JoinRequestStatus.approved,
        createdAt: NOW,
        resolvedAt: NOW,
      });

      const result = await service.resolveJoinRequest(
        LEADER_ID,
        TEAM_ID,
        REQUEST_ID,
        { status: JoinRequestStatus.approved },
      );

      expect(prisma.teamJoinRequest.update).toHaveBeenCalledWith({
        where: { id: REQUEST_ID },
        data: {
          status: JoinRequestStatus.approved,
          resolvedAt: expect.any(Date),
          resolvedByUserId: LEADER_ID,
        },
      });
      expect(prisma.teamMember.upsert).toHaveBeenCalledWith({
        where: { teamId_userId: { teamId: TEAM_ID, userId: ACTOR_ID } },
        create: {
          teamId: TEAM_ID,
          userId: ACTOR_ID,
          role: TeamMemberRole.member,
        },
        update: {},
      });
      expect(result.status).toBe(JoinRequestStatus.approved);
    });

    it('rechaza la solicitud sin crear integrante', async () => {
      const { service, prisma } = buildService();
      prisma.team.findUnique.mockResolvedValue({ leaderId: LEADER_ID });
      prisma.teamJoinRequest.findFirst.mockResolvedValue({
        id: REQUEST_ID,
        userId: ACTOR_ID,
        status: JoinRequestStatus.pending,
      });
      prisma.teamJoinRequest.update.mockResolvedValue({
        id: REQUEST_ID,
        teamId: TEAM_ID,
        userId: ACTOR_ID,
        status: JoinRequestStatus.rejected,
        createdAt: NOW,
        resolvedAt: NOW,
      });

      await service.resolveJoinRequest(LEADER_ID, TEAM_ID, REQUEST_ID, {
        status: JoinRequestStatus.rejected,
      });

      expect(prisma.teamMember.upsert).not.toHaveBeenCalled();
    });

    it('rechaza una resolución pendiente', async () => {
      const { service, prisma } = buildService();
      prisma.team.findUnique.mockResolvedValue({ leaderId: LEADER_ID });

      await expect(
        service.resolveJoinRequest(LEADER_ID, TEAM_ID, REQUEST_ID, {
          status: JoinRequestStatus.pending,
        }),
      ).rejects.toMatchObject({ code: 'INVALID_JOIN_RESOLUTION' });
    });

    it('rechaza una solicitud ya resuelta', async () => {
      const { service, prisma } = buildService();
      prisma.team.findUnique.mockResolvedValue({ leaderId: LEADER_ID });
      prisma.teamJoinRequest.findFirst.mockResolvedValue({
        id: REQUEST_ID,
        userId: ACTOR_ID,
        status: JoinRequestStatus.approved,
      });

      await expect(
        service.resolveJoinRequest(LEADER_ID, TEAM_ID, REQUEST_ID, {
          status: JoinRequestStatus.rejected,
        }),
      ).rejects.toMatchObject({ code: 'JOIN_REQUEST_ALREADY_RESOLVED' });
    });

    it('responde 404 si la solicitud no existe', async () => {
      const { service, prisma } = buildService();
      prisma.team.findUnique.mockResolvedValue({ leaderId: LEADER_ID });
      prisma.teamJoinRequest.findFirst.mockResolvedValue(null);

      await expect(
        service.resolveJoinRequest(LEADER_ID, TEAM_ID, REQUEST_ID, {
          status: JoinRequestStatus.approved,
        }),
      ).rejects.toMatchObject({ code: 'JOIN_REQUEST_NOT_FOUND' });
    });
  });

  describe('listByCompetition', () => {
    it('lista equipos de una competencia publicada', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findUnique.mockResolvedValue({ status: 'published' });
      prisma.team.findMany.mockResolvedValue([teamRow({ _count: { members: 4 } })]);

      const result = await service.listByCompetition(COMPETITION_ID);

      expect(result[0].memberCount).toBe(4);
    });

    it('oculta una competencia en borrador', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findUnique.mockResolvedValue({ status: 'draft' });

      await expect(
        service.listByCompetition(COMPETITION_ID),
      ).rejects.toMatchObject({ code: 'COMPETITION_NOT_FOUND' });
    });
  });
});
