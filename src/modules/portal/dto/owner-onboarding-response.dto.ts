import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  CreatedEstablishmentDefaultSpaceDto,
  CreatedEstablishmentResponseDto,
} from '@/modules/establishments/dto/created-establishment-response.dto';
import type { CreatedEstablishment } from '@/modules/establishments/establishments.service';

export class OwnerOnboardingUserResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'dueno@example.com' })
  email!: string;

  @ApiProperty({ example: 'active' })
  status!: string;

  @ApiProperty({ example: 'Camila Ríos' })
  displayName!: string;

  @ApiProperty({ example: '1012345678' })
  nationalId!: string;

  @ApiProperty({
    example: false,
    description: 'La verificación se completa con POST /auth/verify-email.',
  })
  emailVerified!: boolean;
}

export class OwnerOnboardingVerificationDto {
  @ApiProperty({ example: true })
  required!: boolean;
}

/** Respuesta de POST /portal/owner-onboarding. */
export class OwnerOnboardingResponseDto {
  @ApiProperty({ type: OwnerOnboardingUserResponseDto })
  user!: OwnerOnboardingUserResponseDto;

  @ApiProperty({ type: CreatedEstablishmentResponseDto })
  establishment!: CreatedEstablishment;

  @ApiProperty({ type: CreatedEstablishmentDefaultSpaceDto })
  defaultSpace!: CreatedEstablishmentDefaultSpaceDto;

  @ApiProperty({
    description: 'Membresía owner activa creada junto con la sede.',
  })
  owner!: {
    membershipId: string;
    userId: string;
    status: string;
    groups: string[];
  };

  @ApiProperty({ type: OwnerOnboardingVerificationDto })
  verification!: OwnerOnboardingVerificationDto;

  @ApiPropertyOptional({
    description:
      'Solo en entornos con AUTH_DEV_EXPOSE_TOKENS: token para verificar el correo sin SMTP.',
  })
  dev?: { verificationToken: string };
}
