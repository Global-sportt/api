import { Module } from '@nestjs/common';
import { GeocodingService } from './geocoding.service';

/**
 * Server-only geocoding. The API key lives in the environment; nothing from
 * this module is exported to clients.
 */
@Module({
  providers: [GeocodingService],
  exports: [GeocodingService],
})
export class GeocodingModule {}
