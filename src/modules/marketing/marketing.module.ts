import { Module } from '@nestjs/common';
import { AuthzModule } from '@/common/authz/authz.module';
import { AuthModule } from '@/modules/auth/auth.module';
import { UploadsModule } from '@/modules/uploads/uploads.module';
import { MarketingController } from './marketing.controller';
import { MarketingService } from './marketing.service';

/**
 * Marketing del Maestro: plantillas publicitarias que se envían por WhatsApp a
 * los clientes registrados. Reutiliza el transporte de WhatsApp de `AuthModule`
 * y la firma de cargas de `UploadsModule`.
 */
@Module({
  imports: [AuthzModule, AuthModule, UploadsModule],
  controllers: [MarketingController],
  providers: [MarketingService],
})
export class MarketingModule {}
