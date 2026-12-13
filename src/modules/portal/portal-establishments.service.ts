import { Injectable } from '@nestjs/common';
import { AppError } from '@/common/errors/app-error';
import {
  EstablishmentsService,
  type CreatedEstablishment,
} from '@/modules/establishments/establishments.service';
import { PrismaService } from '@/prisma/prisma.service';
import type { PortalEstablishmentDto } from './dto/portal-establishment.dto';
import { parsePortalEstablishment } from './portal-establishment.helpers';

/**
 * Alta de sede para el actor autenticado (`player`, `staff` o dueño de otras
 * sedes).
 *
 * El owner de la sede nueva es siempre el actor: el contrato no acepta
 * `ownerUserId` y, si llega, la whitelist estricta del pipe global responde
 * 400. Nunca se reutiliza ni se modifica una membresía de otra sede.
 */
@Injectable()
export class PortalEstablishmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly establishments: EstablishmentsService,
  ) {}

  async create(
    actorId: string,
    dto: PortalEstablishmentDto,
    idempotencyHeader?: string,
  ): Promise<CreatedEstablishment> {
    const actor = await this.prisma.user.findUnique({
      where: { id: actorId },
      select: { email: true },
    });

    if (!actor) {
      throw new AppError(
        401,
        'UNAUTHENTICATED',
        'Se requiere autenticación para acceder a este recurso.',
      );
    }

    const parsed = parsePortalEstablishment(dto, actor.email);

    return this.establishments.createParsed(
      actorId,
      { ...parsed, ownerUserId: actorId },
      idempotencyHeader,
    );
  }
}
