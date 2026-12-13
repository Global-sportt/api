import { Module } from '@nestjs/common';
import { AuthzModule } from '@/common/authz/authz.module';
import { PlanCapabilitiesModule } from '@/common/plans/plan-capabilities.module';
import {
  EstablishmentNewsController,
  GeneralNewsController,
} from './news.controller';
import { NewsService } from './news.service';

/**
 * Noticias generales y de sede.
 *
 * `GeneralNewsController` sirve el muro de plataforma; `EstablishmentNewsController`
 * sirve las noticias de una sede y exige la capacidad `noticias.crear` para
 * publicar.
 */
@Module({
  imports: [AuthzModule, PlanCapabilitiesModule],
  controllers: [GeneralNewsController, EstablishmentNewsController],
  providers: [NewsService],
  exports: [NewsService],
})
export class NewsModule {}
