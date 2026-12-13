import { Module } from '@nestjs/common';
import { AuthzModule } from '@/common/authz/authz.module';
import { PlanCapabilitiesModule } from '@/common/plans/plan-capabilities.module';
import {
  EstablishmentNewsController,
  GeneralNewsController,
  PublicNewsController,
} from './news.controller';
import { NewsService } from './news.service';

/**
 * Noticias generales, de sede y feed público.
 *
 * `GeneralNewsController` sirve el muro de plataforma; `EstablishmentNewsController`
 * sirve las noticias de una sede y exige la capacidad `noticias.crear` para
 * publicar; `PublicNewsController` sirve el feed anónimo de la landing con solo
 * contenido activo y vigente.
 */
@Module({
  imports: [AuthzModule, PlanCapabilitiesModule],
  controllers: [
    PublicNewsController,
    GeneralNewsController,
    EstablishmentNewsController,
  ],
  providers: [NewsService],
  exports: [NewsService],
})
export class NewsModule {}
