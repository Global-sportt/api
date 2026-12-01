import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';

/**
 * Declared origin of the card. The gateway does not report the issuer country
 * before the session is created, so while the international surcharge is not
 * being charged the API relies on this declaration to reject those cards.
 */
export class CreateCardPaymentDto {
  @ApiPropertyOptional({
    enum: ['national', 'international'],
    description:
      'Origen declarado de la tarjeta. Con DAVIPAY_REJECT_INTERNATIONAL=true, "international" responde 422.',
  })
  @IsOptional()
  @IsIn(['national', 'international'])
  cardOrigin?: 'national' | 'international';
}
