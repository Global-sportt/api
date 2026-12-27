import {
  CompetitionModality,
  CompetitionStatus,
  PaymentMethod,
  RegistrationStatus,
} from '@prisma/client';
import type { PrismaService } from '@/prisma/prisma.service';
import {
  EventRegistrationsService,
} from '@/modules/eventos/event-registrations.service';
import type {
  EventVenueAccessService,
} from '@/modules/eventos/event-venue-access.service';
import { AppError } from '@/common/errors/app-error';

const ESTABLISHMENT_ID = '11111111-1111-4111-8111-111111111111';
const COMPETITION_ID = '22222222-2222-4222-8222-222222222222';
const REGISTRATION_ID = '33333333-3333-4333-8333-333333333333';
const TEAM_ID = '44444444-4444-4444-8444-444444444444';
const USER_ID = '55555555-5555-4555-8555-555555555555';
const STAFF_ID = '77777777-7777-4777-8777-777777777777';
const LEADER_ID = '66666666-6666-4666-8666-666666666666';
const NOW = new Date('2026-12-02T12:00:00.000Z');

function competitionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: COMPETITION_ID,
    modality: CompetitionModality.individual,
    status: CompetitionStatus.published,
    registrationFeeMinor: 50000n,
    currency: 'COP',
    registrationClosesAt: null,
    ...overrides,
  };
}

function registrationRow(overrides: Record<string, unknown> = {}) {
  return {
    id: REGISTRATION_ID,
    competitionId: COMPETITION_ID,
    teamId: null,
    userId: USER_ID,
    status: RegistrationStatus.pending_payment,
    paymentMethod: null,
    amountMinor: 50000n,
    currency: 'COP',
    paidAt: null,
    groupId: null,
    createdAt: NOW,
    updatedAt: NOW,
    team: null,
    user: {
      id: USER_ID,
      email: 'ana@example.test',
      profile: { displayName: 'Ana Jugadora' },
    },
    ...overrides,
  };
}

interface RegistrationsPrismaMock {
  competition: { findUnique: jest.Mock; findFirst: jest.Mock };
  registration: {
    findFirst: jest.Mock;
    findUnique: jest.Mock;
    findUniqueOrThrow: jest.Mock;
    findMany: jest.Mock;
    create: jest.Mock;
    update: jest.Mock;
    updateMany: jest.Mock;
  };
}

function buildService() {
  const prisma: RegistrationsPrismaMock = {
    competition: { findUnique: jest.fn(), findFirst: jest.fn() },
    registration: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };

  const venues = {
    assertManages: jest.fn(),
    assertCapability: jest.fn(),
  };

  return {
    service: new EventRegistrationsService(
      prisma as unknown as PrismaService,
      venues as unknown as EventVenueAccessService,
    ),
    prisma,
    venues,
  };
}

describe('EventRegistrationsService', () => {
  describe('createIndividual', () => {
    it('crea la inscripción pendiente de pago con el costo de la competencia', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findUnique.mockResolvedValue(competitionRow());
      prisma.registration.findFirst.mockResolvedValue(null);
      prisma.registration.create.mockResolvedValue(registrationRow());

      const result = await service.createIndividual(USER_ID, COMPETITION_ID);

      expect(prisma.registration.create).toHaveBeenCalledWith({
        data: {
          competitionId: COMPETITION_ID,
          userId: USER_ID,
          amountMinor: 50000n,
          currency: 'COP',
          status: RegistrationStatus.pending_payment,
        },
        include: expect.any(Object),
      });
      expect(result.status).toBe(RegistrationStatus.pending_payment);
      expect(result.amountMinor).toBe('50000');
    });

    it('confirma directamente una competencia gratuita', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findUnique.mockResolvedValue(
        competitionRow({ registrationFeeMinor: 0n }),
      );
      prisma.registration.findFirst.mockResolvedValue(null);
      prisma.registration.create.mockResolvedValue(
        registrationRow({
          status: RegistrationStatus.confirmed,
          amountMinor: 0n,
        }),
      );

      await service.createIndividual(USER_ID, COMPETITION_ID);

      expect(prisma.registration.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          status: RegistrationStatus.confirmed,
        }),
        include: expect.any(Object),
      });
    });

    it('rechaza competencia en borrador', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findUnique.mockResolvedValue(
        competitionRow({ status: CompetitionStatus.draft }),
      );

      await expect(
        service.createIndividual(USER_ID, COMPETITION_ID),
      ).rejects.toMatchObject({ code: 'REGISTRATION_NOT_OPEN', status: 409 });
    });

    it('rechaza cuando el plazo de inscripción ya cerró', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findUnique.mockResolvedValue(
        competitionRow({ registrationClosesAt: new Date('2020-01-01T00:00:00Z') }),
      );

      await expect(
        service.createIndividual(USER_ID, COMPETITION_ID),
      ).rejects.toMatchObject({ code: 'REGISTRATION_CLOSED' });
    });

    it('exige equipo en una competencia por equipos', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findUnique.mockResolvedValue(
        competitionRow({ modality: CompetitionModality.teams }),
      );

      await expect(
        service.createIndividual(USER_ID, COMPETITION_ID),
      ).rejects.toMatchObject({
        code: 'INDIVIDUAL_REGISTRATION_NOT_ALLOWED',
        status: 409,
      });
    });

    it('impide la doble inscripción del mismo jugador', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findUnique.mockResolvedValue(competitionRow());
      prisma.registration.findFirst.mockResolvedValue({ id: REGISTRATION_ID });

      await expect(
        service.createIndividual(USER_ID, COMPETITION_ID),
      ).rejects.toMatchObject({ code: 'ALREADY_REGISTERED', status: 409 });
      expect(prisma.registration.create).not.toHaveBeenCalled();
    });

    it('responde 404 cuando la competencia no existe', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findUnique.mockResolvedValue(null);

      await expect(
        service.createIndividual(USER_ID, COMPETITION_ID),
      ).rejects.toMatchObject({ code: 'COMPETITION_NOT_FOUND', status: 404 });
    });
  });

  describe('createForTeam', () => {
    it('crea la inscripción del equipo dentro de la transacción', async () => {
      const { service } = buildService();
      const tx = { registration: { create: jest.fn() } };
      tx.registration.create.mockResolvedValue(
        registrationRow({ teamId: TEAM_ID, userId: null }),
      );

      await service.createForTeam(
        tx as never,
        {
          id: COMPETITION_ID,
          registrationFeeMinor: 0n,
          currency: 'COP',
          status: CompetitionStatus.published,
          registrationClosesAt: null,
        },
        TEAM_ID,
      );

      expect(tx.registration.create).toHaveBeenCalledWith({
        data: {
          competitionId: COMPETITION_ID,
          teamId: TEAM_ID,
          amountMinor: 0n,
          currency: 'COP',
          status: RegistrationStatus.confirmed,
        },
        include: expect.any(Object),
      });
    });
  });

  describe('list', () => {
    it('filtra por competencia, aplica el límite y compone el competidor', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findFirst.mockResolvedValue({ id: COMPETITION_ID });
      prisma.registration.findMany.mockResolvedValue([
        registrationRow({ teamId: TEAM_ID, userId: null, user: null,
          team: { id: TEAM_ID, name: 'Los Cóndores', leaderId: LEADER_ID } }),
      ]);

      const result = await service.list(STAFF_ID, ESTABLISHMENT_ID, COMPETITION_ID, {
        status: RegistrationStatus.confirmed,
        limit: 25,
      });

      expect(prisma.registration.findMany).toHaveBeenCalledWith({
        where: {
          competitionId: COMPETITION_ID,
          status: RegistrationStatus.confirmed,
        },
        include: expect.any(Object),
        orderBy: { createdAt: 'asc' },
        take: 25,
      });
      expect(result[0]).toMatchObject({
        teamName: 'Los Cóndores',
        playerName: null,
      });
    });

    it('usa 50 por defecto y nunca supera 100', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findFirst.mockResolvedValue({ id: COMPETITION_ID });
      prisma.registration.findMany.mockResolvedValue([]);

      await service.list(STAFF_ID, ESTABLISHMENT_ID, COMPETITION_ID, {});
      await service.list(STAFF_ID, ESTABLISHMENT_ID, COMPETITION_ID, { limit: 500 });

      expect(prisma.registration.findMany).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ take: 50 }),
      );
      expect(prisma.registration.findMany).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ take: 100 }),
      );
    });

    it('oculta la competencia de otra sede', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findFirst.mockResolvedValue(null);

      await expect(
        service.list(STAFF_ID, ESTABLISHMENT_ID, COMPETITION_ID, {}),
      ).rejects.toMatchObject({ code: 'COMPETITION_NOT_FOUND' });
    });
  });

  describe('listMine', () => {
    it('incluye inscripciones propias y de equipos donde soy integrante', async () => {
      const { service, prisma } = buildService();
      prisma.registration.findMany.mockResolvedValue([
        registrationRow({
          teamId: TEAM_ID,
          userId: null,
          team: { id: TEAM_ID, name: 'Los Cóndores' },
          competition: {
            name: 'Copa 2027',
            sport: { code: 'futbol' },
          },
        }),
      ]);

      const result = await service.listMine(USER_ID, {});

      expect(prisma.registration.findMany).toHaveBeenCalledWith({
        where: {
          OR: [
            { userId: USER_ID },
            { team: { members: { some: { userId: USER_ID } } } },
          ],
        },
        include: expect.any(Object),
        orderBy: { createdAt: 'desc' },
        take: 50,
      });
      expect(result[0]).toMatchObject({
        competitionName: 'Copa 2027',
        sportCode: 'futbol',
        teamName: 'Los Cóndores',
      });
    });
  });

  describe('updateStatus', () => {
    it('devuelve la inscripción sin escribir cuando el estado es el mismo', async () => {
      const { service, prisma } = buildService();
      prisma.registration.findFirst.mockResolvedValue({
        id: REGISTRATION_ID,
        status: RegistrationStatus.confirmed,
        amountMinor: 50000n,
        paidAt: NOW,
      });
      prisma.registration.findUniqueOrThrow.mockResolvedValue(
        registrationRow({ status: RegistrationStatus.confirmed }),
      );

      const result = await service.updateStatus(
        STAFF_ID,
        ESTABLISHMENT_ID,
        COMPETITION_ID,
        REGISTRATION_ID,
        RegistrationStatus.confirmed,
      );

      expect(prisma.registration.update).not.toHaveBeenCalled();
      expect(prisma.registration.updateMany).not.toHaveBeenCalled();
      expect(result.id).toBe(REGISTRATION_ID);
    });

    it('no confirma una inscripción con costo sin pago', async () => {
      const { service, prisma } = buildService();
      prisma.registration.findFirst.mockResolvedValue({
        id: REGISTRATION_ID,
        status: RegistrationStatus.pending_payment,
        amountMinor: 50000n,
        paidAt: null,
      });

      await expect(
        service.updateStatus(
          STAFF_ID,
          ESTABLISHMENT_ID,
          COMPETITION_ID,
          REGISTRATION_ID,
          RegistrationStatus.confirmed,
        ),
      ).rejects.toMatchObject({ code: 'PAYMENT_REQUIRED', status: 409 });
    });

    it('no cambia una inscripción cancelada', async () => {
      const { service, prisma } = buildService();
      prisma.registration.findFirst.mockResolvedValue({
        id: REGISTRATION_ID,
        status: RegistrationStatus.cancelled,
        amountMinor: 50000n,
        paidAt: null,
      });

      await expect(
        service.updateStatus(
          STAFF_ID,
          ESTABLISHMENT_ID,
          COMPETITION_ID,
          REGISTRATION_ID,
          RegistrationStatus.confirmed,
        ),
      ).rejects.toMatchObject({ code: 'REGISTRATION_CLOSED' });
    });

    it('no devuelve a pendiente de pago una inscripción confirmada', async () => {
      // Una inscripción pagada quedaría pagada y pendiente a la vez.
      const { service, prisma } = buildService();
      prisma.registration.findFirst.mockResolvedValue({
        id: REGISTRATION_ID,
        status: RegistrationStatus.confirmed,
        amountMinor: 50000n,
        paidAt: new Date('2026-12-01T15:30:00.000Z'),
      });

      await expect(
        service.updateStatus(
          STAFF_ID,
          ESTABLISHMENT_ID,
          COMPETITION_ID,
          REGISTRATION_ID,
          RegistrationStatus.pending_payment,
        ),
      ).rejects.toMatchObject({
        code: 'REGISTRATION_ALREADY_CONFIRMED',
        status: 409,
      });
      expect(prisma.registration.updateMany).not.toHaveBeenCalled();
    });

    it('rechaza una inscripción sin escribir un pago', async () => {
      const { service, prisma } = buildService();
      prisma.registration.findFirst.mockResolvedValue({
        id: REGISTRATION_ID,
        status: RegistrationStatus.pending_payment,
        amountMinor: 50000n,
        paidAt: null,
      });
      prisma.registration.findUniqueOrThrow.mockResolvedValue(
        registrationRow({ status: RegistrationStatus.rejected }),
      );

      const result = await service.updateStatus(
        STAFF_ID,
        ESTABLISHMENT_ID,
        COMPETITION_ID,
        REGISTRATION_ID,
        RegistrationStatus.rejected,
      );

      expect(prisma.registration.updateMany).toHaveBeenCalledWith({
        where: {
          id: REGISTRATION_ID,
          competitionId: COMPETITION_ID,
          competition: { establishmentId: ESTABLISHMENT_ID },
          status: RegistrationStatus.pending_payment,
        },
        data: { status: RegistrationStatus.rejected },
      });
      expect(prisma.registration.update).not.toHaveBeenCalled();
      expect(result.status).toBe(RegistrationStatus.rejected);
    });

    it('responde 409 al que pierde la carrera de un cambio de estado', async () => {
      const { service, prisma } = buildService();
      // Leyó `pending_payment`, pero otra petición ya la canceló.
      prisma.registration.findFirst
        .mockResolvedValueOnce({
          id: REGISTRATION_ID,
          status: RegistrationStatus.pending_payment,
          amountMinor: 50000n,
          paidAt: null,
        })
        .mockResolvedValueOnce({ status: RegistrationStatus.cancelled });
      prisma.registration.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.updateStatus(
          STAFF_ID,
          ESTABLISHMENT_ID,
          COMPETITION_ID,
          REGISTRATION_ID,
          RegistrationStatus.rejected,
        ),
      ).rejects.toMatchObject({ code: 'REGISTRATION_CHANGED', status: 409 });
      expect(prisma.registration.update).not.toHaveBeenCalled();
    });

    it('es idempotente si el estado buscado ya se alcanzó en la carrera', async () => {
      const { service, prisma } = buildService();
      prisma.registration.findFirst
        .mockResolvedValueOnce({
          id: REGISTRATION_ID,
          status: RegistrationStatus.pending_payment,
          amountMinor: 50000n,
          paidAt: null,
        })
        .mockResolvedValueOnce({ status: RegistrationStatus.rejected });
      prisma.registration.updateMany.mockResolvedValue({ count: 0 });
      prisma.registration.findUniqueOrThrow.mockResolvedValue(
        registrationRow({ status: RegistrationStatus.rejected }),
      );

      const result = await service.updateStatus(
        STAFF_ID,
        ESTABLISHMENT_ID,
        COMPETITION_ID,
        REGISTRATION_ID,
        RegistrationStatus.rejected,
      );

      expect(result.status).toBe(RegistrationStatus.rejected);
      expect(prisma.registration.update).not.toHaveBeenCalled();
    });
  });

  describe('payManual', () => {
    it('registra efectivo con una escritura condicional y confirma', async () => {
      const { service, prisma } = buildService();
      prisma.registration.findFirst.mockResolvedValue({
        id: REGISTRATION_ID,
        status: RegistrationStatus.pending_payment,
        amountMinor: 50000n,
        paidAt: null,
      });

      const result = await service.payManual(
        STAFF_ID,
        ESTABLISHMENT_ID,
        COMPETITION_ID,
        REGISTRATION_ID,
        { method: PaymentMethod.cash },
      );

      // El `where` es la garantía: solo escribe si nadie pagó todavía y la
      // inscripción sigue vigente.
      expect(prisma.registration.updateMany).toHaveBeenCalledWith({
        where: {
          id: REGISTRATION_ID,
          competitionId: COMPETITION_ID,
          competition: { establishmentId: ESTABLISHMENT_ID },
          paidAt: null,
          status: {
            notIn: [RegistrationStatus.rejected, RegistrationStatus.cancelled],
          },
        },
        data: {
          status: RegistrationStatus.confirmed,
          paymentMethod: PaymentMethod.cash,
          paidAt: expect.any(Date),
        },
      });
      expect(prisma.registration.update).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        status: RegistrationStatus.confirmed,
        amountMinor: '50000',
      });
    });

    it('responde 409 al que pierde la carrera del pago manual', async () => {
      const { service, prisma } = buildService();
      prisma.registration.findFirst
        .mockResolvedValueOnce({
          id: REGISTRATION_ID,
          status: RegistrationStatus.pending_payment,
          amountMinor: 50000n,
          paidAt: null,
        })
        .mockResolvedValueOnce({
          status: RegistrationStatus.confirmed,
          paidAt: NOW,
        });
      prisma.registration.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.payManual(STAFF_ID, ESTABLISHMENT_ID, COMPETITION_ID, REGISTRATION_ID, {
          method: PaymentMethod.cash,
        }),
      ).rejects.toMatchObject({ code: 'ALREADY_PAID', status: 409 });
    });

    it('responde 409 si la inscripción se canceló antes de escribir', async () => {
      const { service, prisma } = buildService();
      prisma.registration.findFirst
        .mockResolvedValueOnce({
          id: REGISTRATION_ID,
          status: RegistrationStatus.pending_payment,
          amountMinor: 50000n,
          paidAt: null,
        })
        .mockResolvedValueOnce({
          status: RegistrationStatus.cancelled,
          paidAt: null,
        });
      prisma.registration.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.payManual(STAFF_ID, ESTABLISHMENT_ID, COMPETITION_ID, REGISTRATION_ID, {
          method: PaymentMethod.cash,
        }),
      ).rejects.toMatchObject({ code: 'REGISTRATION_CLOSED', status: 409 });
    });

    it('rechaza card en el pago manual', async () => {
      const { service } = buildService();

      await expect(
        service.payManual(STAFF_ID, ESTABLISHMENT_ID, COMPETITION_ID, REGISTRATION_ID, {
          method: PaymentMethod.card,
        }),
      ).rejects.toMatchObject({
        code: 'CARD_PAYMENT_REQUIRES_DAVIPAY',
        status: 400,
      });
    });

    it('rechaza una inscripción cerrada', async () => {
      const { service, prisma } = buildService();
      prisma.registration.findFirst.mockResolvedValue({
        id: REGISTRATION_ID,
        status: RegistrationStatus.rejected,
        amountMinor: 50000n,
        paidAt: null,
      });

      await expect(
        service.payManual(STAFF_ID, ESTABLISHMENT_ID, COMPETITION_ID, REGISTRATION_ID, {
          method: PaymentMethod.transfer,
        }),
      ).rejects.toMatchObject({ code: 'REGISTRATION_CLOSED' });
    });

    it('rechaza una inscripción ya pagada', async () => {
      const { service, prisma } = buildService();
      prisma.registration.findFirst.mockResolvedValue({
        id: REGISTRATION_ID,
        status: RegistrationStatus.confirmed,
        amountMinor: 50000n,
        paidAt: NOW,
      });

      await expect(
        service.payManual(STAFF_ID, ESTABLISHMENT_ID, COMPETITION_ID, REGISTRATION_ID, {
          method: PaymentMethod.cash,
        }),
      ).rejects.toMatchObject({ code: 'ALREADY_PAID' });
    });

    it('rechaza una inscripción gratuita', async () => {
      const { service, prisma } = buildService();
      prisma.registration.findFirst.mockResolvedValue({
        id: REGISTRATION_ID,
        status: RegistrationStatus.confirmed,
        amountMinor: 0n,
        paidAt: null,
      });

      await expect(
        service.payManual(STAFF_ID, ESTABLISHMENT_ID, COMPETITION_ID, REGISTRATION_ID, {
          method: PaymentMethod.cash,
        }),
      ).rejects.toMatchObject({ code: 'REGISTRATION_FREE' });
    });
  });

  describe('assertPayer', () => {
    it('acepta al jugador dueño de la inscripción', async () => {
      const { service, prisma } = buildService();
      prisma.registration.findUnique.mockResolvedValue({
        id: REGISTRATION_ID,
        amountMinor: 50000n,
        currency: 'COP',
        status: RegistrationStatus.pending_payment,
        competitionId: COMPETITION_ID,
        userId: USER_ID,
        team: null,
      });

      const result = await service.assertPayer(USER_ID, REGISTRATION_ID);

      expect(result.amountMinor).toBe(50000n);
    });

    it('acepta al líder del equipo', async () => {
      const { service, prisma } = buildService();
      prisma.registration.findUnique.mockResolvedValue({
        id: REGISTRATION_ID,
        amountMinor: 50000n,
        currency: 'COP',
        status: RegistrationStatus.pending_payment,
        competitionId: COMPETITION_ID,
        userId: null,
        team: { leaderId: LEADER_ID },
      });

      await expect(
        service.assertPayer(LEADER_ID, REGISTRATION_ID),
      ).resolves.toMatchObject({ id: REGISTRATION_ID });
    });

    it('niega a un jugador ajeno con 403', async () => {
      const { service, prisma } = buildService();
      prisma.registration.findUnique.mockResolvedValue({
        id: REGISTRATION_ID,
        amountMinor: 50000n,
        currency: 'COP',
        status: RegistrationStatus.pending_payment,
        competitionId: COMPETITION_ID,
        userId: USER_ID,
        team: { leaderId: LEADER_ID },
      });

      await expect(
        service.assertPayer('otro', REGISTRATION_ID),
      ).rejects.toMatchObject({
        code: 'REGISTRATION_PAYMENT_FORBIDDEN',
        status: 403,
      });
    });

    it('responde 404 si la inscripción no existe', async () => {
      const { service, prisma } = buildService();
      prisma.registration.findUnique.mockResolvedValue(null);

      await expect(
        service.assertPayer(USER_ID, REGISTRATION_ID),
      ).rejects.toMatchObject({ code: 'REGISTRATION_NOT_FOUND' });
    });
  });

  describe('assertRegistrationOpen', () => {
    it('acepta una competencia publicada sin fecha de cierre', () => {
      const { service } = buildService();

      expect(() =>
        service.assertRegistrationOpen({
          status: CompetitionStatus.published,
          registrationClosesAt: null,
        }),
      ).not.toThrow();
    });

    it('rechaza una competencia que no está publicada ni dentro del plazo', async () => {
      const { service } = buildService();

      expect(() =>
        service.assertRegistrationOpen({
          status: CompetitionStatus.in_progress,
          registrationClosesAt: null,
        }),
      ).toThrow('La competencia no está abierta para inscripciones.');
    });
  });

  describe('gestión de la sede', () => {
    it('rechaza cambiar el estado sin la capacidad del plan, sin escribir nada', async () => {
      const { service, prisma, venues } = buildService();
      venues.assertManages.mockRejectedValue(
        new AppError(403, 'CAPABILITY_DENIED', 'El plan no incluye eventos.'),
      );

      await expect(
        service.updateStatus(
          STAFF_ID,
          ESTABLISHMENT_ID,
          COMPETITION_ID,
          REGISTRATION_ID,
          RegistrationStatus.confirmed,
        ),
      ).rejects.toMatchObject({ code: 'CAPABILITY_DENIED', status: 403 });

      expect(venues.assertManages).toHaveBeenCalledWith(
        STAFF_ID,
        ESTABLISHMENT_ID,
      );
      expect(prisma.registration.findFirst).not.toHaveBeenCalled();
      expect(prisma.registration.update).not.toHaveBeenCalled();
    });

    it('rechaza el pago manual sin la capacidad del plan, sin escribir nada', async () => {
      const { service, prisma, venues } = buildService();
      venues.assertManages.mockRejectedValue(
        new AppError(403, 'CAPABILITY_DENIED', 'El plan no incluye eventos.'),
      );

      await expect(
        service.payManual(STAFF_ID, ESTABLISHMENT_ID, COMPETITION_ID, REGISTRATION_ID, {
          method: PaymentMethod.cash,
        }),
      ).rejects.toMatchObject({ code: 'CAPABILITY_DENIED', status: 403 });

      expect(prisma.registration.findFirst).not.toHaveBeenCalled();
      expect(prisma.registration.update).not.toHaveBeenCalled();
    });

    it('rechaza listar inscripciones sin gestión de la sede', async () => {
      const { service, prisma, venues } = buildService();
      venues.assertManages.mockRejectedValue(
        new AppError(403, 'VENUE_FORBIDDEN', 'No gestionas la sede.'),
      );

      await expect(
        service.list(STAFF_ID, ESTABLISHMENT_ID, COMPETITION_ID, {}),
      ).rejects.toMatchObject({ code: 'VENUE_FORBIDDEN', status: 403 });

      expect(prisma.registration.findMany).not.toHaveBeenCalled();
    });

    it('registra el pago manual con gestión de la sede y el plan contratado', async () => {
      const { service, prisma, venues } = buildService();
      prisma.registration.findFirst.mockResolvedValue({
        id: REGISTRATION_ID,
        status: RegistrationStatus.pending_payment,
        amountMinor: 50000n,
        paidAt: null,
      });

      const result = await service.payManual(
        STAFF_ID,
        ESTABLISHMENT_ID,
        COMPETITION_ID,
        REGISTRATION_ID,
        { method: PaymentMethod.cash },
      );

      expect(venues.assertManages).toHaveBeenCalledWith(
        STAFF_ID,
        ESTABLISHMENT_ID,
      );
      expect(prisma.registration.updateMany).toHaveBeenCalledWith({
        where: expect.objectContaining({
          id: REGISTRATION_ID,
          competitionId: COMPETITION_ID,
          competition: { establishmentId: ESTABLISHMENT_ID },
          paidAt: null,
        }),
        data: {
          status: RegistrationStatus.confirmed,
          paymentMethod: PaymentMethod.cash,
          paidAt: expect.any(Date),
        },
      });
      expect(result.status).toBe(RegistrationStatus.confirmed);
    });
  });
});
