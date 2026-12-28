import { Module } from '@nestjs/common';
import { AuthzModule } from '@/common/authz/authz.module';
import { VenueRecommendationsController } from './venue-recommendations.controller';
import { VenueRecommendationsService } from './venue-recommendations.service';

/**
 * Sedes recomendadas para el usuario autenticado.
 *
 * Reutiliza el mapeo del catálogo público (`public-venue-catalog.ts`) y el
 * promedio de estrellas del módulo de reseñas: el feed solo decide el alcance
 * (cercanas → ciudad de registro → todas) y el orden por calificación.
 */
@Module({
  imports: [AuthzModule],
  controllers: [VenueRecommendationsController],
  providers: [VenueRecommendationsService],
})
export class VenueRecommendationsModule {}
