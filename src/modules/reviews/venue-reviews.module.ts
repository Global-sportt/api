import { Module } from '@nestjs/common';
import { AuthzModule } from '@/common/authz/authz.module';
import {
  MyVenueReviewController,
  PublicVenueReviewsController,
} from './venue-reviews.controller';
import { VenueReviewsService } from './venue-reviews.service';
import { VenueReviewsWriteService } from './venue-reviews-write.service';

/**
 * Calificaciones y reseñas de sede.
 *
 * `PublicVenueReviewsController` sirve la lista anónima de reseñas;
 * `MyVenueReviewController` expone la reseña propia (leer y guardar) para
 * cualquier usuario con sesión que haya jugado en la sede. El promedio de
 * estrellas que consume el catálogo público se calcula en
 * `venue-rating-summary.ts`, compartido con el módulo de establecimientos.
 */
@Module({
  imports: [AuthzModule],
  controllers: [PublicVenueReviewsController, MyVenueReviewController],
  providers: [VenueReviewsService, VenueReviewsWriteService],
  exports: [VenueReviewsService],
})
export class VenueReviewsModule {}
