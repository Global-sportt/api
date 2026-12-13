import { Injectable } from '@nestjs/common';
import {
  CompetitionStatus,
  PaymentMethod,
  Prisma,
  RegistrationStatus,
} from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/prisma/prisma.service';
import {
  ListRegistrationsQueryDto,
  MyRegistrationDto,
  RegisterRegistrationPaymentDto,
  RegistrationDto,
  RegistrationPaymentResponseDto,
  RegistrationWithCompetitorDto,
} from './dto/registration.dto';
import { EventVenueAccessService } from './event-venue-access.service';

const REGISTRATION_INCLUDE = {
  team: { select: { id: true, name: true, leaderId: true } },
  user: {
    select: {
      id: true,
      email: true,
      profile: { select: { displayName: true } },
    },
  },
} satisfies Prisma.RegistrationInclude;

const MY_REGISTRATION_INCLUDE = {
  team: { select: { id: true, name: true } },
  competition: { include: { sport: true } },
} satisfies Prisma.RegistrationInclude;

type RegistrationRecord = Prisma.RegistrationGetPayload<{
  include: typeof REGISTRATION_INCLUDE;
}>;
type MyRegistrationRecord = Prisma.RegistrationGetPayload<{
  include: typeof MY_REGISTRATION_INCLUDE;
}>;
type RegistrationCompetition = {
  id: string;
  registrationFeeMinor: bigint;
  currency: string;
  status: CompetitionStatus;
  registrationClosesAt: Date | null;
};

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

/**
 * Inscripciones y su pago. Una inscripción de equipo la crea
 * `EventTeamsService` dentro de la misma transacción del equipo; una
 * individual la crea este servicio.
 *
 * Regla de dinero: con costo > 0 la inscripción nace `pending_payment` y
 * `confirmed` exige `paidAt`; una competencia gratuita nace `confirmed`.
 */
@Injectable()
export class EventRegistrationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly venues: EventVenueAccessService,
  ) {}

  async createIndividual(
    actorId: string,
    competitionId: string,
  ): Promise<RegistrationDto> {
    const competition = await this.loadCompetition(competitionId);
    this.assertRegistrationOpen(competition);

    if (competition.modality !== 'individual') {
      throw new AppError(
        409,
        'INDIVIDUAL_REGISTRATION_NOT_ALLOWED',
        'La competencia es por equipos: crea o únete a un equipo.',
      );
    }

    const existing = await this.prisma.registration.findFirst({
      where: { competitionId, userId: actorId },
      select: { id: true },
    });
    if (existing) {
      throw new AppError(
        409,
        'ALREADY_REGISTERED',
        'Ya tienes una inscripción en esta competencia.',
      );
    }

    const registration = await this.prisma.registration.create({
      data: {
        competitionId,
        userId: actorId,
        amountMinor: competition.registrationFeeMinor,
        currency: competition.currency,
        ...initialStatus(competition.registrationFeeMinor),
      },
      include: REGISTRATION_INCLUDE,
    });

    return toRegistrationDto(registration);
  }

  /**
   * Crea la inscripción de un equipo recién creado, dentro de la transacción
   * del equipo. No valida el estado de la competencia: `EventTeamsService` ya
   * lo hizo antes de abrir la transacción.
   */
  async createForTeam(
    tx: Prisma.TransactionClient,
    competition: RegistrationCompetition,
    teamId: string,
  ): Promise<RegistrationDto> {
    const registration = await tx.registration.create({
      data: {
        competitionId: competition.id,
        teamId,
        amountMinor: competition.registrationFeeMinor,
        currency: competition.currency,
        ...initialStatus(competition.registrationFeeMinor),
      },
      include: REGISTRATION_INCLUDE,
    });

    return toRegistrationDto(registration);
  }

  async list(
    actorId: string,
    establishmentId: string,
    competitionId: string,
    query: ListRegistrationsQueryDto,
  ): Promise<RegistrationWithCompetitorDto[]> {
    await this.requireCompetition(actorId, establishmentId, competitionId);

    const limit = Math.min(Math.max(query.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);

    const registrations = await this.prisma.registration.findMany({
      where: {
        competitionId,
        ...(query.status ? { status: query.status } : {}),
      },
      include: REGISTRATION_INCLUDE,
      orderBy: { createdAt: 'asc' },
      take: limit,
    });

    return registrations.map((registration) => ({
      ...toRegistrationDto(registration),
      teamName: registration.team?.name ?? null,
      playerName: displayNameOf(registration),
    }));
  }

  async listMine(
    actorId: string,
    query: ListRegistrationsQueryDto,
  ): Promise<MyRegistrationDto[]> {
    const limit = Math.min(Math.max(query.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);

    const registrations = await this.prisma.registration.findMany({
      where: {
        OR: [
          { userId: actorId },
          { team: { members: { some: { userId: actorId } } } },
        ],
        ...(query.status ? { status: query.status } : {}),
      },
      include: MY_REGISTRATION_INCLUDE,
      orderBy: { createdAt: 'desc' },
      take: limit,
    });

    return registrations.map((registration) => toMyRegistrationDto(registration));
  }

  async updateStatus(
    actorId: string,
    establishmentId: string,
    competitionId: string,
    registrationId: string,
    status: RegistrationStatus,
  ): Promise<RegistrationDto> {
    await this.venues.assertManages(actorId, establishmentId);
    const registration = await this.prisma.registration.findFirst({
      where: {
        id: registrationId,
        competitionId,
        competition: { establishmentId },
      },
      select: {
        id: true,
        status: true,
        amountMinor: true,
        paidAt: true,
      },
    });

    if (!registration) throw registrationNotFound();

    if (registration.status === status) {
      return this.loadRegistration(registrationId);
    }

    assertStatusChange(registration, status);

    // Escritura condicional sobre el estado leído: dos cambios simultáneos
    // (por ejemplo cancelar y confirmar) no se pisan. El que pierde recibe 409
    // con el estado real; si el estado buscado ya se alcanzó, es idempotente.
    const written = await this.prisma.registration.updateMany({
      where: {
        id: registrationId,
        competitionId,
        competition: { establishmentId },
        status: registration.status,
        ...(status === RegistrationStatus.confirmed && registration.amountMinor > 0n
          ? { paidAt: { not: null } }
          : {}),
      },
      data: { status },
    });

    if (written.count === 0) {
      const current = await this.prisma.registration.findFirst({
        where: { id: registrationId, competitionId, competition: { establishmentId } },
        select: { status: true },
      });
      if (!current) throw registrationNotFound();
      if (current.status === status) return this.loadRegistration(registrationId);

      throw registrationChanged();
    }

    return this.loadRegistration(registrationId);
  }

  async payManual(
    actorId: string,
    establishmentId: string,
    competitionId: string,
    registrationId: string,
    dto: RegisterRegistrationPaymentDto,
  ): Promise<RegistrationPaymentResponseDto> {
    if (dto.method === PaymentMethod.card) throw cardPaymentRequiresGateway();

    await this.venues.assertManages(actorId, establishmentId);

    const payment = await this.registerManualPayment({
      establishmentId,
      competitionId,
      registrationId,
      method: dto.method,
    });

    return {
      registrationId,
      status: RegistrationStatus.confirmed,
      paymentMethod: dto.method,
      paidAt: payment.paidAt.toISOString(),
      amountMinor: payment.amountMinor.toString(),
    };
  }

  /**
   * Registra el pago manual de una inscripción pendiente.
   *
   * La escritura es condicional (`paidAt` nulo y estado vigente): dos cobros
   * simultáneos leen lo mismo y solo el primero escribe. El que pierde recibe
   * 409 con el estado que encontró después, así que no sobrescribe el método ni
   * la fecha del ganador ni revive una cancelación concurrente.
   */
  private async registerManualPayment(
    input: ManualPaymentInput,
  ): Promise<{ amountMinor: bigint; paidAt: Date }> {
    const scope = registrationScope(input);
    const registration = await this.prisma.registration.findFirst({
      where: scope,
      select: { status: true, amountMinor: true, paidAt: true },
    });

    if (!registration) throw registrationNotFound();
    assertPaymentOpen(registration);

    const paidAt = new Date();
    const written = await this.prisma.registration.updateMany({
      where: { ...scope, paidAt: null, status: { notIn: CLOSED_STATUSES } },
      data: {
        status: RegistrationStatus.confirmed,
        paymentMethod: input.method,
        paidAt,
      },
    });

    if (written.count === 0) {
      throw manualPaymentConflict(
        await this.prisma.registration.findFirst({
          where: scope,
          select: { status: true, paidAt: true },
        }),
      );
    }

    return { amountMinor: registration.amountMinor, paidAt };
  }

  /**
   * Comprueba que el actor pueda pagar una inscripción: el jugador individual
   * dueño o el líder del equipo. El personal de la sede usa el pago manual.
   */
  async assertPayer(
    actorId: string,
    registrationId: string,
  ): Promise<{ id: string; amountMinor: bigint; currency: string; status: RegistrationStatus; competitionId: string }> {
    const registration = await this.prisma.registration.findUnique({
      where: { id: registrationId },
      select: {
        id: true,
        amountMinor: true,
        currency: true,
        status: true,
        competitionId: true,
        userId: true,
        team: { select: { leaderId: true } },
      },
    });

    if (!registration) throw registrationNotFound();

    const isOwner = registration.userId === actorId;
    const isLeader = registration.team?.leaderId === actorId;
    if (!isOwner && !isLeader) {
      throw new AppError(
        403,
        'REGISTRATION_PAYMENT_FORBIDDEN',
        'Solo el jugador inscrito o el líder del equipo puede pagar la inscripción.',
      );
    }

    return {
      id: registration.id,
      amountMinor: registration.amountMinor,
      currency: registration.currency,
      status: registration.status,
      competitionId: registration.competitionId,
    };
  }

  async loadCompetition(competitionId: string): Promise<RegistrationCompetition & { modality: 'teams' | 'individual' }> {
    const competition = await this.prisma.competition.findUnique({
      where: { id: competitionId },
      select: {
        id: true,
        modality: true,
        status: true,
        registrationFeeMinor: true,
        currency: true,
        registrationClosesAt: true,
      },
    });

    if (!competition) {
      throw new AppError(
        404,
        'COMPETITION_NOT_FOUND',
        'La competencia no existe.',
      );
    }

    return competition;
  }

  assertRegistrationOpen(competition: {
    status: CompetitionStatus;
    registrationClosesAt: Date | null;
  }): void {
    if (competition.status !== CompetitionStatus.published) {
      throw new AppError(
        409,
        'REGISTRATION_NOT_OPEN',
        'La competencia no está abierta para inscripciones.',
      );
    }

    if (
      competition.registrationClosesAt !== null &&
      competition.registrationClosesAt.getTime() <= Date.now()
    ) {
      throw new AppError(
        409,
        'REGISTRATION_CLOSED',
        'El plazo de inscripción ya cerró.',
      );
    }
  }

  private async requireCompetition(
    actorId: string,
    establishmentId: string,
    competitionId: string,
  ): Promise<void> {
    await this.venues.assertManages(actorId, establishmentId);
    const competition = await this.prisma.competition.findFirst({
      where: { id: competitionId, establishmentId },
      select: { id: true },
    });
    if (!competition) {
      throw new AppError(
        404,
        'COMPETITION_NOT_FOUND',
        'La competencia no existe en la sede.',
      );
    }
  }

  private async loadRegistration(id: string): Promise<RegistrationDto> {
    const registration = await this.prisma.registration.findUniqueOrThrow({
      where: { id },
      include: REGISTRATION_INCLUDE,
    });

    return toRegistrationDto(registration);
  }

}

function toRegistrationDto(registration: RegistrationRecord): RegistrationDto {
  return {
    id: registration.id,
    competitionId: registration.competitionId,
    teamId: registration.teamId,
    userId: registration.userId,
    status: registration.status,
    paymentMethod: registration.paymentMethod,
    amountMinor: registration.amountMinor.toString(),
    currency: registration.currency,
    paidAt: registration.paidAt?.toISOString() ?? null,
    groupId: registration.groupId,
    createdAt: registration.createdAt.toISOString(),
    updatedAt: registration.updatedAt.toISOString(),
  };
}

function toMyRegistrationDto(
  registration: MyRegistrationRecord,
): MyRegistrationDto {
  return {
    id: registration.id,
    competitionId: registration.competitionId,
    teamId: registration.teamId,
    userId: registration.userId,
    status: registration.status,
    paymentMethod: registration.paymentMethod,
    amountMinor: registration.amountMinor.toString(),
    currency: registration.currency,
    paidAt: registration.paidAt?.toISOString() ?? null,
    groupId: registration.groupId,
    createdAt: registration.createdAt.toISOString(),
    updatedAt: registration.updatedAt.toISOString(),
    competitionName: registration.competition.name,
    sportCode: registration.competition.sport.code,
    teamName: registration.team?.name ?? null,
  };
}

function initialStatus(registrationFeeMinor: bigint): {
  status: RegistrationStatus;
} {
  return {
    status:
      registrationFeeMinor > 0n
        ? RegistrationStatus.pending_payment
        : RegistrationStatus.confirmed,
  };
}

function displayNameOf(registration: RegistrationRecord): string | null {
  return (
    registration.user?.profile?.displayName ??
    registration.user?.email ??
    null
  );
}

function registrationNotFound(): AppError {
  return new AppError(
    404,
    'REGISTRATION_NOT_FOUND',
    'La inscripción no existe en la competencia.',
  );
}

interface ManualPaymentInput {
  establishmentId: string;
  competitionId: string;
  registrationId: string;
  method: PaymentMethod;
}

/** Alcance de una inscripción de la sede: todo cobro manual pasa por aquí. */
function registrationScope(
  input: Pick<
    ManualPaymentInput,
    'establishmentId' | 'competitionId' | 'registrationId'
  >,
): Prisma.RegistrationWhereInput {
  return {
    id: input.registrationId,
    competitionId: input.competitionId,
    competition: { establishmentId: input.establishmentId },
  };
}

/** Rechaza una inscripción que no admite un cobro. */
function assertPaymentOpen(registration: {
  status: RegistrationStatus;
  amountMinor: bigint;
  paidAt: Date | null;
}): void {
  if (isClosed(registration.status)) throw registrationClosedForPayment();
  if (registration.paidAt !== null) throw alreadyPaid();
  if (registration.amountMinor === 0n) throw registrationFree();
}

/**
 * El que perdió la carrera de la escritura condicional: 409 con el estado real
 * que encontró después, no con el que leyó antes de escribir.
 */
function manualPaymentConflict(
  current: { status: RegistrationStatus; paidAt: Date | null } | null,
): AppError {
  if (!current) return registrationNotFound();
  if (current.paidAt !== null) return alreadyPaid();
  if (isClosed(current.status)) return registrationClosedForPayment();

  return new AppError(
    409,
    'REGISTRATION_CHANGED',
    'La inscripción cambió de estado y no admite el pago.',
  );
}

function registrationClosedForPayment(): AppError {
  return new AppError(
    409,
    'REGISTRATION_CLOSED',
    'La inscripción está cerrada y no admite pagos.',
  );
}

function alreadyPaid(): AppError {
  return new AppError(
    409,
    'ALREADY_PAID',
    'La inscripción ya tiene un pago registrado.',
  );
}

function registrationFree(): AppError {
  return new AppError(
    409,
    'REGISTRATION_FREE',
    'La inscripción no tiene costo y no requiere pago.',
  );
}

function cardPaymentRequiresGateway(): AppError {
  return new AppError(
    400,
    'CARD_PAYMENT_REQUIRES_DAVIPAY',
    'El pago con tarjeta se inicia con el endpoint de DaviPay.',
  );
}

/** Otro cambio (o un pago) ganó la carrera sobre el estado leído. */
function registrationChanged(): AppError {
  return new AppError(
    409,
    'REGISTRATION_CHANGED',
    'La inscripción cambió de estado mientras se actualizaba; vuelve a intentarlo.',
  );
}

/** `rejected` y `cancelled` son estados finales: no admiten cambios ni pagos. */
function isClosed(status: RegistrationStatus): boolean {
  return (
    status === RegistrationStatus.rejected ||
    status === RegistrationStatus.cancelled
  );
}

/**
 * Reglas de un cambio de estado pedido por la sede: no revive lo cerrado, no
 * devuelve a pendiente de pago lo ya pagado y no confirma lo que tiene costo
 * sin pago registrado.
 */
function assertStatusChange(
  registration: {
    status: RegistrationStatus;
    amountMinor: bigint;
    paidAt: Date | null;
  },
  status: RegistrationStatus,
): void {
  if (isClosed(registration.status)) {
    throw new AppError(
      409,
      'REGISTRATION_CLOSED',
      'La inscripción está cancelada y no admite cambios.',
    );
  }

  // `confirmed` es terminal en el sentido del dinero: una inscripción pagada
  // no vuelve a `pending_payment` (quedaría pagada y pendiente a la vez).
  if (
    registration.status === RegistrationStatus.confirmed &&
    status === RegistrationStatus.pending_payment
  ) {
    throw new AppError(
      409,
      'REGISTRATION_ALREADY_CONFIRMED',
      'Una inscripción confirmada no vuelve a pendiente de pago.',
    );
  }

  if (
    status === RegistrationStatus.confirmed &&
    registration.amountMinor > 0n &&
    registration.paidAt === null
  ) {
    throw new AppError(
      409,
      'PAYMENT_REQUIRED',
      'La inscripción tiene costo y aún no registra el pago.',
    );
  }
}

/** Los mismos estados finales, para el `where` de una escritura condicional. */
const CLOSED_STATUSES: RegistrationStatus[] = [
  RegistrationStatus.rejected,
  RegistrationStatus.cancelled,
];
