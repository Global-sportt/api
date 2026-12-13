import { Injectable } from '@nestjs/common';
import { AuthEventType, VerificationTokenType } from '@prisma/client';
import { AppConfigService } from '@/config/app-config.service';
import { AppError } from '@/common/errors/app-error';
import type { RequestMetadata } from '@/common/http/request-metadata';
import { AppLogger } from '@/common/logging/app-logger.service';
import { normalizeEmail } from '@/common/utils/crypto.util';
import { shouldExposeDevAuthTokens } from '@/modules/auth/auth-dev-tokens';
import { AuthEventsService } from '@/modules/auth/services/auth-events.service';
import { MailerService } from '@/modules/auth/services/mailer.service';
import { PasswordService } from '@/modules/auth/services/password.service';
import { VerificationTokenService } from '@/modules/auth/services/verification-token.service';
import {
  EstablishmentsService,
  type CreatedEstablishment,
} from '@/modules/establishments/establishments.service';
import type { ParsedCreateEstablishment } from '@/modules/establishments/establishment-create.helpers';
import { NATIONAL_ID_PATTERN } from '@/modules/users/profile.constants';
import {
  createActiveUserWithPlayerGroup,
  type CreatedUserWithProfile,
} from '@/modules/users/user-provisioning';
import { PrismaService } from '@/prisma/prisma.service';
import type { OwnerOnboardingDto } from './dto/owner-onboarding.dto';
import type { OwnerOnboardingResponseDto } from './dto/owner-onboarding-response.dto';
import { parsePortalEstablishment } from './portal-establishment.helpers';

const DISPLAY_NAME_MAX_LENGTH = 120;

interface OnboardingAccountInput {
  email: string;
  displayName: string;
  nationalId: string;
  passwordHash: string;
  parsed: Omit<ParsedCreateEstablishment, 'ownerUserId'>;
}

interface OnboardingOutcome {
  user: CreatedUserWithProfile;
  establishment: CreatedEstablishment;
}

@Injectable()
export class OwnerOnboardingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly establishments: EstablishmentsService,
    private readonly passwords: PasswordService,
    private readonly verification: VerificationTokenService,
    private readonly events: AuthEventsService,
    private readonly mailer: MailerService,
    private readonly config: AppConfigService,
    private readonly logger: AppLogger,
  ) {}

  /**
   * Creates the owner account and its first establishment in one transaction:
   * active user + profile + global `player` group, establishment, tenant
   * groups, active owner membership and default space. Any failure rolls the
   * whole flow back, so no orphan account or venue is left behind.
   *
   * Email verification happens after the commit, mirroring `/auth/register`.
   */
  async onboardOwner(
    dto: OwnerOnboardingDto,
    meta: RequestMetadata,
  ): Promise<OwnerOnboardingResponseDto> {
    const email = normalizeEmail(dto.user.email);
    const displayName = requireDisplayName(dto.user.displayName);
    const nationalId = requireNationalId(dto.user.nationalId);

    this.passwords.assertPolicy(dto.user.password, { email, displayName });
    const passwordHash = await this.passwords.hash(dto.user.password);
    const parsed = parsePortalEstablishment(dto.establishment, email);

    const outcome = await this.createAccount({
      email,
      displayName,
      nationalId,
      passwordHash,
      parsed,
    });
    const token = await this.issueVerification(outcome.user, email, meta);

    this.logCreated(outcome);

    const exposeToken = shouldExposeDevAuthTokens(this.config);
    return {
      user: {
        id: outcome.user.id,
        email: outcome.user.email,
        status: outcome.user.status,
        displayName,
        nationalId,
        emailVerified: outcome.user.emailVerifiedAt !== null,
      },
      establishment: outcome.establishment,
      defaultSpace: outcome.establishment.defaultSpace,
      owner: outcome.establishment.owner,
      verification: { required: true },
      ...(exposeToken ? { dev: { verificationToken: token } } : {}),
    };
  }

  /**
   * Account + venue inside one transaction. Split out from `onboardOwner` so
   * the orchestration reads as validation, creation, verification and audit.
   */
  private async createAccount(
    input: OnboardingAccountInput,
  ): Promise<OnboardingOutcome> {
    return this.prisma.$transaction(async (tx) => {
      const slugTaken = await tx.establishment.findUnique({
        where: { slug: input.parsed.slug },
        select: { id: true },
      });
      if (slugTaken) {
        throw new AppError(
          409,
          'ESTABLISHMENT_SLUG_TAKEN',
          'El slug de la sede ya está en uso.',
        );
      }

      // Generic message: the response must not reveal which personal datum is
      // already registered (account enumeration).
      const existingAccount = await tx.user.findFirst({
        where: {
          OR: [{ email: input.email }, { profile: { nationalId: input.nationalId } }],
        },
        select: { id: true },
      });
      if (existingAccount) {
        throw new AppError(
          409,
          'ACCOUNT_ALREADY_EXISTS',
          'Ya existe una cuenta con esos datos.',
        );
      }

      const user = await createActiveUserWithPlayerGroup(tx, {
        email: input.email,
        passwordHash: input.passwordHash,
        profile: {
          displayName: input.displayName,
          nationalId: input.nationalId,
        },
      });

      const establishment = await this.establishments.createForNewOwner(tx, {
        ...input.parsed,
        ownerUserId: user.id,
      });

      return { user, establishment };
    });
  }

  /** Audit trail for the created venue: ids only, never personal data. */
  private logCreated(outcome: OnboardingOutcome): void {
    this.logger.raw.info(
      {
        event: 'establishment.created',
        via: 'portal.owner-onboarding',
        actorId: outcome.user.id,
        establishmentId: outcome.establishment.id,
        ownerUserId: outcome.user.id,
        membershipId: outcome.establishment.owner.membershipId,
        decision: 'allow',
      },
      'establishment.created',
    );
  }

  /**
   * Verification token + email after the transaction commits. Same behaviour
   * as `/auth/register`: a failure here does not undo the created account.
   */
  private async issueVerification(
    user: CreatedUserWithProfile,
    email: string,
    meta: RequestMetadata,
  ): Promise<string> {
    const token = await this.verification.issue(
      user.id,
      VerificationTokenType.verify_email,
    );

    await this.events.record({
      type: AuthEventType.register,
      userId: user.id,
      identifier: email,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      userAgent: meta.userAgent,
    });
    await this.mailer.sendVerificationEmail(email, token);

    return token;
  }
}

function requireNationalId(value: string): string {
  const nationalId = value.trim();
  if (!NATIONAL_ID_PATTERN.test(nationalId)) {
    throw fieldError(
      'user.nationalId',
      'nationalId debe tener entre 6 y 10 dígitos.',
    );
  }
  return nationalId;
}

function requireDisplayName(value: string): string {
  const trimmed = value?.trim() ?? '';
  if (!trimmed || trimmed.length > DISPLAY_NAME_MAX_LENGTH) {
    throw fieldError(
      'user.displayName',
      'El campo user.displayName es obligatorio o supera el límite.',
    );
  }
  return trimmed;
}

function fieldError(field: string, message: string): AppError {
  return new AppError(400, 'VALIDATION_ERROR', message, [
    { field, constraints: ['invalid'] },
  ]);
}
