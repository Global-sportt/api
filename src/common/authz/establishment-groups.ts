import { Prisma } from '@prisma/client';
import { reconcileEstablishmentGroups } from './authz-provisioning';

/**
 * Creates or reconciles the `owner` and `staff` system groups of an
 * establishment.
 *
 * Kept as the entry point used inside the establishment-creation transaction;
 * the deploy backfill calls the same `reconcileEstablishmentGroups`. It is
 * idempotent and now also removes grants that are no longer part of the
 * contract, not only adds the missing ones.
 *
 * Must run inside the same transaction that creates the establishment and its
 * first membership (T4), so a tenant cannot be left without an owner.
 */
export async function provisionEstablishmentGroups(
  tx: Prisma.TransactionClient,
  establishmentId: string,
): Promise<void> {
  await reconcileEstablishmentGroups(tx, establishmentId);
}
