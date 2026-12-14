import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import type { SubscriptionConsentType } from '@prisma/client';

const CONSENT_TYPES = ['stored_reference', 'masked_card_data'] as const;

export class GrantConsentDto {
  @ApiProperty({
    enum: CONSENT_TYPES,
    description:
      'Consentimiento explícito e independiente del cobro automático. `stored_reference` cubre la referencia tokenizada; `masked_card_data`, los dígitos enmascarados.',
  })
  @IsIn(CONSENT_TYPES)
  type!: SubscriptionConsentType;
}
