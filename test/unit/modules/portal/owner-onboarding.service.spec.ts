jest.mock('@cerbos/orm-prisma', () => ({ queryPlanToPrisma: jest.fn() }));

import { GroupScope, UserStatus } from '@prisma/client';
import type { AppConfigService } from '@/config/app-config.service';
import type { AppLogger } from '@/common/logging/app-logger.service';
import type {
  AuthEventsService,
} from '@/modules/auth/services/auth-events.service';
import type { MailerService } from '@/modules/auth/services/mailer.service';
import type { PasswordService } from '@/modules/auth/services/password.service';
import type {
  VerificationTokenService,
} from '@/modules/auth/services/verification-token.service';
import type {
  EstablishmentsService,
} from '@/modules/establishments/establishments.service';
import type { PrismaService } from '@/prisma/prisma.service';
import type {
  OwnerOnboardingDto,
} from '@/modules/portal/dto/owner-onboarding.dto';
import {
  OwnerOnboardingService,
} from '@/modules/portal/owner-onboarding.service';

const PLAYER_GROUP_ID = 'player-group-id';

const dto: OwnerOnboardingDto = {
  user: {
    email: 'Dueno@Example.com',
    nationalId: '1012345678',
    displayName: '  Camila Ríos  ',
    password: 'frase-larga-2026',
  },
  establishment: {
    name: 'Cancha Norte',
    slug: 'cancha-norte',
    transferKey: 'llave-transferencia',
  },
};

function build(options: {
  createForNewOwner?: jest.Mock;
  slugTaken?: boolean;
  existingAccount?: boolean;
} = {}) {
  const createForNewOwner =
    options.createForNewOwner ??
    jest.fn().mockResolvedValue({
      id: 'est-1',
      name: 'Cancha Norte',
      slug: 'cancha-norte',
      defaultSpace: { id: 'space-1' },
      owner: {
        membershipId: 'membership-1',
        userId: 'user-1',
        status: 'active',
        groups: ['owner'],
      },
    });

  const tx = {
    establishment: {
      findUnique: jest
        .fn()
        .mockResolvedValue(options.slugTaken ? { id: 'other' } : null),
    },
    user: {
      findFirst: jest
        .fn()
        .mockResolvedValue(options.existingAccount ? { id: 'other' } : null),
      create: jest.fn().mockResolvedValue({
        id: 'user-1',
        email: 'dueno@example.com',
        status: UserStatus.active,
        emailVerifiedAt: null,
        profile: { displayName: 'Camila Ríos' },
      }),
    },
    securityGroup: {
      findFirst: jest.fn().mockResolvedValue({ id: PLAYER_GROUP_ID }),
    },
    userGlobalGroup: { create: jest.fn().mockResolvedValue({}) },
  };

  const prisma = {
    $transaction: jest.fn((run: (client: typeof tx) => unknown) => run(tx)),
  } as unknown as PrismaService;

  const verification = {
    issue: jest.fn().mockResolvedValue('token-1'),
  } as unknown as VerificationTokenService;
  const events = { record: jest.fn().mockResolvedValue(undefined) } as unknown as AuthEventsService;
  const mailer = {
    sendVerificationEmail: jest.fn().mockResolvedValue(undefined),
  } as unknown as MailerService;
  const passwords = {
    assertPolicy: jest.fn(),
    hash: jest.fn().mockResolvedValue('hash-1'),
  } as unknown as PasswordService;
  const config = {
    env: { AUTH_DEV_EXPOSE_TOKENS: true },
    isProduction: false,
  } as unknown as AppConfigService;
  const logger = { raw: { info: jest.fn() } } as unknown as AppLogger;

  const service = new OwnerOnboardingService(
    prisma,
    { createForNewOwner } as unknown as EstablishmentsService,
    passwords,
    verification,
    events,
    mailer,
    config,
    logger,
  );

  return { service, tx, verification, mailer, events, createForNewOwner, prisma };
}

describe('OwnerOnboardingService', () => {
  it('crea usuario activo con grupo player y la sede en la misma transacción', async () => {
    const { service, tx, createForNewOwner, verification } = build();

    const result = await service.onboardOwner(dto, { requestId: 'req-1' });

    expect(tx.user.create).toHaveBeenCalledWith({
      data: {
        email: 'dueno@example.com',
        passwordHash: 'hash-1',
        profile: {
          create: { displayName: 'Camila Ríos', nationalId: '1012345678' },
        },
      },
      include: { profile: true },
    });
    expect(tx.userGlobalGroup.create).toHaveBeenCalledWith({
      data: {
        userId: 'user-1',
        groupId: PLAYER_GROUP_ID,
        groupScope: GroupScope.global,
      },
    });
    expect(createForNewOwner).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ ownerUserId: 'user-1', slug: 'cancha-norte' }),
    );
    expect(verification.issue).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      user: { id: 'user-1', emailVerified: false, displayName: 'Camila Ríos' },
      owner: { groups: ['owner'], status: 'active' },
      verification: { required: true },
      dev: { verificationToken: 'token-1' },
    });
  });

  it('revierte todo si falla la creación de la sede: sin correo ni token', async () => {
    const failure = new Error('sede rota');
    const { service, verification, events, mailer } = build({
      createForNewOwner: jest.fn().mockRejectedValue(failure),
    });

    await expect(service.onboardOwner(dto, { requestId: 'req-1' })).rejects.toBe(
      failure,
    );
    // El commit nunca ocurrió: no se emite token, ni evento, ni correo.
    expect(verification.issue).not.toHaveBeenCalled();
    expect(events.record).not.toHaveBeenCalled();
    expect(mailer.sendVerificationEmail).not.toHaveBeenCalled();
  });

  it('no crea usuario cuando el slug ya está en uso', async () => {
    const { service, tx, createForNewOwner } = build({ slugTaken: true });

    await expect(
      service.onboardOwner(dto, { requestId: 'req-1' }),
    ).rejects.toMatchObject({ code: 'ESTABLISHMENT_SLUG_TAKEN' });
    expect(tx.user.create).not.toHaveBeenCalled();
    expect(createForNewOwner).not.toHaveBeenCalled();
  });

  it('no crea usuario cuando el correo o la cédula ya existen', async () => {
    const { service, tx } = build({ existingAccount: true });

    await expect(
      service.onboardOwner(dto, { requestId: 'req-1' }),
    ).rejects.toMatchObject({
      code: 'ACCOUNT_ALREADY_EXISTS',
      message: 'Ya existe una cuenta con esos datos.',
    });
    expect(tx.user.create).not.toHaveBeenCalled();
  });

  it('valida la cédula antes de abrir la transacción', async () => {
    const { service, prisma } = build();

    await expect(
      service.onboardOwner(
        { ...dto, user: { ...dto.user, nationalId: '12' } },
        { requestId: 'req-1' },
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
