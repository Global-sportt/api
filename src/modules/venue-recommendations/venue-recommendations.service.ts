import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/prisma/prisma.service';
import {
  customerPoint,
  loadActiveVenueCandidates,
  paginate,
  publishedVenueSummary,
} from '@/modules/establishments/public-venue-catalog';
import {
  MAX_RADIUS_KM,
  NEARBY_RADIUS_KM,
  type ListMyVenuesQueryDto,
} from './dto/list-my-venues-query.dto';
import { sortRecommendedVenues } from './venue-recommendation-ranking';
import { selectVenueCandidates } from './venue-recommendation-scope';
import type {
  MyVenueFeed,
  VenueFeedScope,
} from './venue-recommendations.types';

/**
 * Feed de sedes del usuario autenticado.
 *
 * 1. Si el cliente comparte su ubicación, entran las sedes activas dentro del
 *    radio pedido (`radiusKm`, 25 km por defecto).
 * 2. Si no la comparte —o no hay ninguna sede tan cerca— entran las sedes
 *    activas de la ciudad de registro del perfil (`Profile.residenceCity`).
 * 3. Si tampoco hay ciudad registrada (o no tiene sedes), entran todas las
 *    activas, para no devolver una pantalla vacía.
 *
 * El conjunto resultante se ordena de la mejor a la peor calificada y se
 * pagina con el mismo contrato que el catálogo público.
 */
@Injectable()
export class VenueRecommendationsService {
  constructor(private readonly prisma: PrismaService) {}

  async listForUser(
    userId: string,
    query: ListMyVenuesQueryDto = {},
  ): Promise<MyVenueFeed> {
    const point = customerPoint(query);
    const radiusKm = normalizeRadius(query.radiusKm);
    const residenceCity = await this.residenceCity(userId);
    // La distancia llega sin redondear: el radio decide con el valor exacto y
    // el redondeo se aplica al publicar.
    const venues = await loadActiveVenueCandidates(this.prisma, point);

    const selection = selectVenueCandidates(venues, {
      hasPoint: point !== null,
      residenceCity,
      radiusKm,
    });
    const ranked = sortRecommendedVenues(selection.items, point !== null);

    return {
      scope: selection.scope,
      residenceCity: scopingCity(selection.scope, residenceCity),
      radiusKm: selection.scope === 'nearby' ? radiusKm : null,
      ...paginate(
        ranked.map(publishedVenueSummary),
        query.page,
        query.pageSize,
      ),
    };
  }

  /** Ciudad de registro del perfil; `null` si la cuenta aún no la tiene. */
  private async residenceCity(userId: string): Promise<string | null> {
    const profile = await this.prisma.profile.findUnique({
      where: { userId },
      select: { residenceCity: true },
    });
    const city = profile?.residenceCity?.trim();

    return city ? city : null;
  }
}

/** Solo se publica la ciudad cuando fue la que acotó el feed. */
function scopingCity(
  scope: VenueFeedScope,
  residenceCity: string | null,
): string | null {
  return scope === 'city' ? residenceCity : null;
}

function normalizeRadius(value: number | undefined): number {
  if (!value || Number.isNaN(value)) return NEARBY_RADIUS_KM;
  return Math.min(Math.max(value, 1), MAX_RADIUS_KM);
}
