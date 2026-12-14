import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

/**
 * Never carries a PAN, expiry or CVC: only a provider-issued tokenized
 * reference and/or the already-masked last four digits. Each field requires its
 * own consent, and the current provider contract does not issue tokens.
 */
export class AttachPaymentMethodDto {
  @ApiPropertyOptional({
    description: 'Referencia tokenizada emitida por el proveedor.',
    minLength: 8,
    maxLength: 200,
  })
  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(200)
  tokenReference?: string;

  @ApiPropertyOptional({
    description: 'Últimos dígitos enmascarados, por ejemplo `**** 1234`.',
    example: '**** 1234',
  })
  @IsOptional()
  @IsString()
  @Matches(/^\*{4,}\s?\d{4}$/, {
    message: 'maskedCard debe venir enmascarado, por ejemplo "**** 1234".',
  })
  maskedCard?: string;
}
