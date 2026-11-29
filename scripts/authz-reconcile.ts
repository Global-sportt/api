import { PrismaClient } from '@prisma/client';
import { assertCatalogMatches } from '../src/common/authz/authz-catalog-check';
import { reconcileAuthz } from '../src/common/authz/authz-provisioning';

/**
 * Idempotent authorization deploy task.
 *
 *   npm run authz:reconcile   upserts the catalogue and reconciles every group
 *   npm run authz:check       read-only preflight; exits 1 on any difference
 *
 * Run it before starting a release that adds a permission code or changes the
 * grant arrays. The API refuses to start while the catalogue is stale.
 */
const prisma = new PrismaClient();

async function main(): Promise<void> {
  if (process.argv.includes('--check')) {
    await assertCatalogMatches(prisma);
    console.log(
      'Catálogo de permisos OK: la base coincide con PERMISSION_CATALOG.',
    );
    return;
  }

  const result = await reconcileAuthz(prisma);
  console.log(
    JSON.stringify(
      { event: 'authz.reconcile', ...result },
      null,
      2,
    ),
  );
}

main()
  .catch((error: unknown) => {
    console.error('No se pudo reconciliar la autorización.');
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
