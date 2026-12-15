import { GroupScope, type Prisma, type ProfileSex } from '@prisma/client';
import { PLAYER_GROUP_SLUG, SYSTEM_KEY_PLAYER } from '@/common/authz/permissions';
import { normalizeEmail } from '@/common/utils/crypto.util';

export interface NewUserProfileInput {
  displayName: string;
  nationalId?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  residenceAddress?: string | null;
  residenceCity?: string | null;
  residenceCountry?: string | null;
  residenceCityCode?: string | null;
  birthDate?: Date | null;
  sex?: ProfileSex | null;
}

export type CreatedUserWithProfile = Prisma.UserGetPayload<{
  include: { profile: true };
}>;

/**
 * Q11: todo usuario registrado recibe el grupo global `player`, incluso si
 * más adelante es owner o staff de una sede. El seed es obligatorio; si el
 * grupo no existe, el alta falla en lugar de crear un usuario sin permisos.
 *
 * Compartido por `/auth/register` y el onboarding de dueño del portal para que
 * ambos caminos asignen exactamente el mismo grupo global.
 */
export async function assignGlobalPlayerGroup(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<void> {
  const playerGroup = await tx.securityGroup.findFirst({
    where: {
      establishmentId: null,
      systemKey: SYSTEM_KEY_PLAYER,
      scope: GroupScope.global,
    },
    select: { id: true },
  });

  if (!playerGroup) {
    throw new Error(
      `No existe el grupo global de sistema "${PLAYER_GROUP_SLUG}" (${SYSTEM_KEY_PLAYER}). Ejecuta "npx prisma db seed" antes de registrar usuarios.`,
    );
  }

  await tx.userGlobalGroup.create({
    data: {
      userId,
      groupId: playerGroup.id,
      groupScope: GroupScope.global,
    },
  });
}

/**
 * Creates an active local user with its profile and the global `player` group
 * inside the caller's transaction, so a bigger flow (e.g. owner onboarding)
 * can roll the whole thing back atomically.
 */
export async function createActiveUserWithPlayerGroup(
  tx: Prisma.TransactionClient,
  input: {
    email: string;
    passwordHash: string;
    profile: NewUserProfileInput;
  },
): Promise<CreatedUserWithProfile> {
  const user = await tx.user.create({
    data: {
      email: normalizeEmail(input.email),
      passwordHash: input.passwordHash,
      profile: { create: input.profile },
    },
    include: { profile: true },
  });

  await assignGlobalPlayerGroup(tx, user.id);
  return user;
}
