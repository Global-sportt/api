import { GroupScope, PrismaClient } from '@prisma/client';
import * as argon2 from 'argon2';
import { reconcileAuthz } from '@/common/authz/authz-provisioning';
import {
  CAPABILITY_CATALOG,
  PLAN_SEED,
} from '@/common/plans/capabilities';

const prisma = new PrismaClient();

/**
 * Siembra el catálogo de capacidades y los planes iniciales.
 *
 * Es idempotente y aditivo: crea o actualiza el nombre/texto de lo que falta,
 * nunca borra un beneficio que Negocio haya quitado con el endpoint del
 * Maestro. `prisma db seed` sobre una base existente deja la capa gratuita y
 * las capacidades listas sin tocar las sedes (el default de la columna ya las
 * backfillea en la migración).
 */
async function seedPlans(): Promise<void> {
  for (const capability of CAPABILITY_CATALOG) {
    await prisma.capability.upsert({
      where: { code: capability.code },
      create: {
        code: capability.code,
        name: capability.name,
        description: capability.description,
      },
      update: {
        name: capability.name,
        description: capability.description,
      },
    });
  }

  for (const plan of PLAN_SEED) {
    await prisma.plan.upsert({
      where: { id: plan.id },
      create: { id: plan.id, name: plan.name },
      update: { name: plan.name },
    });

    for (const benefit of plan.benefits) {
      await prisma.planBenefit.upsert({
        where: {
          planId_capabilityCode: {
            planId: plan.id,
            capabilityCode: benefit.capability,
          },
        },
        create: {
          planId: plan.id,
          capabilityCode: benefit.capability,
          label: benefit.label,
        },
        update: { label: benefit.label },
      });
    }
  }

  console.log(
    `Planes listos: ${PLAN_SEED.length} planes; ${CAPABILITY_CATALOG.length} capacidades.`,
  );
}

/**
 * Seeds the catalogue and reconciles the system groups.
 *
 * The same routine backs the deploy task (`npm run authz:reconcile`), so a
 * `prisma db seed` on an existing database also repairs missing permissions
 * and grants instead of only handling a fresh install.
 */
async function seedAuthorization(): Promise<{
  playerGroupId: string;
  platformAdminGroupId: string;
}> {
  const result = await reconcileAuthz(prisma);

  console.log(
    `Catálogo listo: ${result.permissions} permisos; grupos globales reconciliados; ${result.establishments} sedes reconciliadas.`,
  );

  return {
    playerGroupId: result.playerGroupId,
    platformAdminGroupId: result.platformAdminGroupId,
  };
}

async function linkAdminToGlobalGroups(
  tx: Pick<PrismaClient, 'userGlobalGroup'>,
  userId: string,
  input: { playerGroupId: string; platformAdminGroupId: string },
): Promise<void> {
  for (const groupId of [input.playerGroupId, input.platformAdminGroupId]) {
    await tx.userGlobalGroup.upsert({
      where: {
        userId_groupId: { userId, groupId },
      },
      create: {
        userId,
        groupId,
        groupScope: GroupScope.global,
      },
      update: {
        groupScope: GroupScope.global,
      },
    });
  }
}

async function seedAdmin(input: {
  playerGroupId: string;
  platformAdminGroupId: string;
}): Promise<void> {
  const email = process.env.SEED_ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.SEED_ADMIN_PASSWORD;
  const displayName = process.env.SEED_ADMIN_NAME?.trim() || 'Administrador';

  if (!email || !password) {
    console.log(
      'Seed de admin omitido: define SEED_ADMIN_EMAIL y SEED_ADMIN_PASSWORD para crear un admin.',
    );
    return;
  }

  if (password.length < 12) {
    throw new Error('SEED_ADMIN_PASSWORD debe tener al menos 12 caracteres.');
  }

  const passwordHash = await argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: 19_456,
    timeCost: 2,
    parallelism: 1,
    hashLength: 32,
  });

  const user = await prisma.$transaction(async (tx) => {
    const admin = await tx.user.upsert({
      where: { email },
      create: {
        email,
        passwordHash,
        emailVerifiedAt: new Date(),
        profile: { create: { displayName } },
      },
      update: {
        passwordHash,
        emailVerifiedAt: new Date(),
        status: 'active',
        profile: {
          upsert: {
            create: { displayName },
            update: { displayName },
          },
        },
      },
    });

    // Q11: todo usuario registrado conserva el grupo global player.
    await linkAdminToGlobalGroups(tx, admin.id, input);

    return admin;
  });

  console.log(`Admin listo: ${user.email} (${user.id})`);
}

/**
 * Catálogo global de deportes. `code` es el identificador estable que usa la
 * tabla de posiciones (`futbol` → puntos/GF/GC/tarjetas; `padel`/`tenis` →
 * partidos/sets/games). El seed es idempotente por `code`.
 */
async function seedSports(): Promise<void> {
  const sports = [
    { code: 'futbol', name: 'Fútbol' },
    { code: 'padel', name: 'Pádel' },
    { code: 'tenis', name: 'Tenis' },
  ];

  for (const sport of sports) {
    await prisma.sport.upsert({
      where: { code: sport.code },
      create: sport,
      update: { name: sport.name },
    });
  }

  console.log(`Deportes listos: ${sports.map((sport) => sport.code).join(', ')}.`);
}

async function main(): Promise<void> {
  await seedPlans();
  const groups = await seedAuthorization();
  await seedSports();
  await seedAdmin(groups);
}

main()
  .catch((error: unknown) => {
    console.error('No se pudo ejecutar el seed', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
