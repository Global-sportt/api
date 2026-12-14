import { Injectable } from '@nestjs/common';
import {
  AuthEventType,
  Prisma,
  UserStatus,
  VerificationTokenType,
} from '@prisma/client';
import { AppConfigService } from '@/config/app-config.service';
import { shouldExposeDevAuthTokens } from '@/modules/auth/auth-dev-tokens';
import type { RequestMetadata } from '@/common/http/request-metadata';
import { normalizeEmail } from '@/common/utils/crypto.util';
import { buildRegisterProfileFields } from '@/modules/auth/register-profile-fields';
import type { RegisterDto } from '@/modules/auth/dto/register.dto';
import { UsersService } from '@/modules/users/users.service';
import { AuthEventsService } from './auth-events.service';
import { MailerService } from './mailer.service';
import { PasswordService } from './password.service';
import { VerificationTokenService } from './verification-token.service';

const GENERIC_REGISTER_MESSAGE =
  'Si el correo puede registrarse, enviamos un enlace de verificación. Revisa tu bandeja de entrada y spam.';

export interface RegisterResult {
  message: string;
  dev?: { verificationToken: string };
}

@Injectable()
export class RegisterAccountService {
  constructor(
    private readonly users: UsersService,
    private readonly passwords: PasswordService,
    private readonly verification: VerificationTokenService,
    private readonly events: AuthEventsService,
    private readonly mailer: MailerService,
    private readonly config: AppConfigService,
  ) {}

  async register(dto: RegisterDto, meta: RequestMetadata): Promise<RegisterResult> {
    const email = normalizeEmail(dto.email);
    const existing = await this.users.findByEmail(email);

    if (existing) {
      if (
        existing.status === UserStatus.active &&
        existing.emailVerifiedAt === null &&
        existing.passwordHash !== null
      ) {
        const token = await this.verification.issue(
          existing.id,
          VerificationTokenType.verify_email,
        );
        await this.mailer.sendVerificationEmail(email, token);
        return this.registerResult(token);
      }
      return this.registerResult();
    }

    const profile = buildRegisterProfileFields(dto);

    this.passwords.assertPolicy(dto.password, {
      email,
      displayName: profile.displayName,
    });
    const passwordHash = await this.passwords.hash(dto.password);

    try {
      const user = await this.users.createLocalUser({
        email,
        passwordHash,
        profile: {
          firstName: profile.firstName,
          lastName: profile.lastName,
          nationalId: profile.nationalId,
          residenceAddress: profile.residenceAddress,
          residenceCity: profile.residenceCity,
          residenceCountry: profile.residenceCountry,
          residenceCityCode: profile.residenceCityCode,
          birthDate: profile.birthDate,
          sex: profile.sex,
        },
      });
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
      return this.registerResult(token);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        if (nationalIdUniqueTarget(error)) {
          return this.registerResult();
        }
        return this.registerResult();
      }
      throw error;
    }
  }

  private registerResult(token?: string): RegisterResult {
    return {
      message: GENERIC_REGISTER_MESSAGE,
      ...(token && shouldExposeDevAuthTokens(this.config)
        ? { dev: { verificationToken: token } }
        : {}),
    };
  }
}

function nationalIdUniqueTarget(
  error: Prisma.PrismaClientKnownRequestError,
): boolean {
  const target = error.meta?.target;
  if (Array.isArray(target)) {
    return target.some(
      (entry) =>
        entry === 'national_id' ||
        entry === 'nationalId' ||
        String(entry).includes('national'),
    );
  }
  if (typeof target === 'string') {
    return target.includes('national');
  }
  return false;
}