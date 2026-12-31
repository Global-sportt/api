import { Injectable } from '@nestjs/common';
import { Prisma, ProfileSex, UserStatus } from '@prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { normalizeEmail } from '@/common/utils/crypto.util';
import { normalizeColombianMobile } from '@/common/phone/phone-number';
import { buildDisplayName, DEFAULT_OAUTH_DISPLAY_NAME } from './profile.constants';
import {
  assignGlobalPlayerGroup,
  createActiveUserWithPlayerGroup,
} from './user-provisioning';

export const userWithProfile = {
  profile: true,
} satisfies Prisma.UserInclude;

export type UserWithProfile = Prisma.UserGetPayload<{
  include: typeof userWithProfile;
}>;

export interface RegisterProfileInput {
  firstName: string;
  lastName: string;
  nationalId: string;
  residenceAddress: string;
  residenceCity: string;
  residenceCountry: string;
  residenceCityCode: string;
  birthDate: Date;
  sex: ProfileSex;
}

export interface PublicUser {
  id: string;
  email: string;
  status: UserStatus;
  emailVerified: boolean;
  displayName: string | null;
  firstName: string | null;
  lastName: string | null;
  nationalId: string | null;
  residenceAddress: string | null;
  residenceCity: string | null;
  residenceCountry: string | null;
  residenceCityCode: string | null;
  birthDate: string | null;
  sex: ProfileSex | null;
  avatarUrl: string | null;
  locale: string;
  createdAt: string;
}

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<UserWithProfile | null> {
    return this.prisma.user.findUnique({
      where: { id },
      include: userWithProfile,
    });
  }

  async findByEmail(email: string): Promise<UserWithProfile | null> {
    return this.prisma.user.findUnique({
      where: { email: normalizeEmail(email) },
      include: userWithProfile,
    });
  }

  /**
   * Busca la cuenta activa dueña de un celular.
   *
   * El perfil guarda el teléfono como lo escribió la persona (`300 123 4567`,
   * `+57 300...`, `0057 300...`), así que la comparación se hace en el formato
   * canónico `57` + 10 dígitos reconstruido en SQL: un número de otro país no
   * coincide por compartir los últimos diez dígitos.
   *
   * Solo cuentas activas y una única coincidencia: si dos cuentas activas
   * comparten el número no se elige una al azar, se devuelve `null` hasta que
   * los datos se limpien.
   */
  async findByPhone(phone: string): Promise<UserWithProfile | null> {
    const canonical = normalizeColombianMobile(phone);
    if (!canonical) return null;
    const rows = await this.prisma.$queryRaw<Array<{ user_id: string }>>`
      SELECT user_id
      FROM (
        SELECT
          u."id" AS user_id,
          CASE
            WHEN regexp_replace(p."phone", '[^0-9]', '', 'g') LIKE '00%'
              THEN substr(regexp_replace(p."phone", '[^0-9]', '', 'g'), 3)
            ELSE regexp_replace(p."phone", '[^0-9]', '', 'g')
          END AS digits
        FROM "profiles" p
        JOIN "users" u ON u."id" = p."user_id"
        WHERE p."phone" IS NOT NULL
          AND u."status"::text = ${UserStatus.active}
      ) candidates
      WHERE CASE
        WHEN digits ~ '^57[0-9]{10}$' THEN digits
        WHEN digits ~ '^[0-9]{10}$' THEN '57' || digits
      END = ${canonical}
      LIMIT 2
    `;
    if (rows.length !== 1) return null;
    return this.findById(rows[0].user_id);
  }

  async findOAuthAccount(
    provider: string,
    providerAccountId: string,
  ): Promise<UserWithProfile | null> {
    const account = await this.prisma.oAuthAccount.findUnique({
      where: {
        provider_providerAccountId: { provider, providerAccountId },
      },
      include: { user: { include: userWithProfile } },
    });
    return account?.user ?? null;
  }

  async createLocalUser(input: {
    email: string;
    passwordHash: string;
    profile: RegisterProfileInput;
  }): Promise<UserWithProfile> {
    const displayName = buildDisplayName(
      input.profile.firstName,
      input.profile.lastName,
    );

    return this.prisma.$transaction((tx) =>
      createActiveUserWithPlayerGroup(tx, {
        email: input.email,
        passwordHash: input.passwordHash,
        profile: {
          displayName,
          firstName: input.profile.firstName,
          lastName: input.profile.lastName,
          nationalId: input.profile.nationalId,
          residenceAddress: input.profile.residenceAddress,
          residenceCity: input.profile.residenceCity,
          residenceCountry: input.profile.residenceCountry,
          residenceCityCode: input.profile.residenceCityCode,
          birthDate: input.profile.birthDate,
          sex: input.profile.sex,
        },
      }),
    );
  }

  async createOAuthUser(input: {
    email: string;
    displayName?: string;
    avatarUrl?: string;
    provider: string;
    providerAccountId: string;
  }): Promise<UserWithProfile> {
    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          email: normalizeEmail(input.email),
          emailVerifiedAt: new Date(),
          profile: {
            create: {
              displayName:
                input.displayName?.trim() || DEFAULT_OAUTH_DISPLAY_NAME,
              avatarUrl: input.avatarUrl,
            },
          },
          oauthAccounts: {
            create: {
              provider: input.provider,
              providerAccountId: input.providerAccountId,
              email: normalizeEmail(input.email),
              lastLoginAt: new Date(),
            },
          },
        },
        include: userWithProfile,
      });

      await this.assignPlayerGroup(tx, user.id);
      return user;
    });
  }

  async linkOAuthAccount(input: {
    userId: string;
    provider: string;
    providerAccountId: string;
    email: string;
  }): Promise<void> {
    await this.prisma.oAuthAccount.upsert({
      where: {
        provider_providerAccountId: {
          provider: input.provider,
          providerAccountId: input.providerAccountId,
        },
      },
      create: {
        userId: input.userId,
        provider: input.provider,
        providerAccountId: input.providerAccountId,
        email: normalizeEmail(input.email),
        lastLoginAt: new Date(),
      },
      update: {
        userId: input.userId,
        email: normalizeEmail(input.email),
        lastLoginAt: new Date(),
      },
    });
  }

  async markEmailVerified(userId: string): Promise<void> {
    await this.prisma.user.updateMany({
      where: { id: userId, emailVerifiedAt: null },
      data: { emailVerifiedAt: new Date() },
    });
  }

  async setPassword(
    userId: string,
    passwordHash: string,
    markEmailVerified = false,
  ): Promise<void> {
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        passwordHash,
        ...(markEmailVerified ? { emailVerifiedAt: new Date() } : {}),
      },
    });
  }

  async touchLastLogin(
    userId: string,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    const db = tx ?? this.prisma;
    await db.user.update({
      where: { id: userId },
      data: { lastLoginAt: new Date() },
    });
  }

  async updateOAuthLogin(input: {
    userId: string;
    provider: string;
    providerAccountId: string;
    displayName?: string;
    avatarUrl?: string;
  }): Promise<void> {
    const now = new Date();
    const profileData: {
      displayName?: string;
      avatarUrl?: string;
    } = {};

    if (input.displayName) profileData.displayName = input.displayName;
    if (input.avatarUrl) profileData.avatarUrl = input.avatarUrl;

    const oauthUpdate = this.prisma.oAuthAccount.update({
      where: {
        provider_providerAccountId: {
          provider: input.provider,
          providerAccountId: input.providerAccountId,
        },
      },
      data: { lastLoginAt: now },
    });
    const userUpdate = this.prisma.user.update({
      where: { id: input.userId },
      data: { lastLoginAt: now },
    });

    if (Object.keys(profileData).length > 0) {
      await this.prisma.$transaction([
        oauthUpdate,
        userUpdate,
        this.prisma.profile.updateMany({
          where: {
            userId: input.userId,
            OR: [{ displayName: null }, { avatarUrl: null }],
          },
          data: profileData,
        }),
      ]);
      return;
    }

    await this.prisma.$transaction([oauthUpdate, userUpdate]);
  }

  async listDirectory(): Promise<PublicUser[]> {
    const users = await this.prisma.user.findMany({
      where: { status: { not: UserStatus.deleted } },
      include: userWithProfile,
      orderBy: { email: 'asc' },
    });
    return users.map((user) => this.toPublicUser(user));
  }

  toPublicUser(user: UserWithProfile): PublicUser {
    return {
      id: user.id,
      email: user.email,
      status: user.status,
      emailVerified: user.emailVerifiedAt !== null,
      displayName: user.profile?.displayName ?? null,
      firstName: user.profile?.firstName ?? null,
      lastName: user.profile?.lastName ?? null,
      nationalId: user.profile?.nationalId ?? null,
      residenceAddress: user.profile?.residenceAddress ?? null,
      residenceCity: user.profile?.residenceCity ?? null,
      residenceCountry: user.profile?.residenceCountry ?? null,
      residenceCityCode: user.profile?.residenceCityCode ?? null,
      birthDate: formatBirthDate(user.profile?.birthDate ?? null),
      sex: user.profile?.sex ?? null,
      avatarUrl: user.profile?.avatarUrl ?? null,
      locale: user.profile?.locale ?? 'es-CO',
      createdAt: user.createdAt.toISOString(),
    };
  }

  /**
   * Q11: todo usuario registrado recibe el grupo global `player`, incluso si
   * más adelante es owner o staff de una sede. El seed es obligatorio; si el
   * grupo no existe, el alta falla en lugar de crear un usuario sin permisos.
   */
  private async assignPlayerGroup(
    tx: Prisma.TransactionClient,
    userId: string,
  ): Promise<void> {
    await assignGlobalPlayerGroup(tx, userId);
  }
}

function formatBirthDate(value: Date | null): string | null {
  if (!value) return null;
  return value.toISOString().slice(0, 10);
}
