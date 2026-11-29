import { Injectable, OnApplicationBootstrap } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { assertCatalogMatches } from './authz-catalog-check';

/**
 * Fail-fast guard for a stale permission catalogue.
 *
 * The release that introduces a permission code cannot serve traffic before
 * the deploy task has upserted it. Without this check the first symptom is a
 * 500 while creating an establishment or a 403 for every owner, which is much
 * harder to diagnose than a startup error naming the missing codes.
 */
@Injectable()
export class AuthzCatalogPreflight implements OnApplicationBootstrap {
  constructor(private readonly prisma: PrismaService) {}

  async onApplicationBootstrap(): Promise<void> {
    await assertCatalogMatches(this.prisma);
  }
}
