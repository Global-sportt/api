import { ApiProperty } from '@nestjs/swagger';
import { EstablishmentResponseDto } from './establishment-response.dto';

export class CreatedEstablishmentDefaultSpaceDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'Cancha principal' })
  name!: string;

  @ApiProperty({ example: 'principal' })
  slug!: string;

  @ApiProperty({ example: 'futbol' })
  sport!: string;

  @ApiProperty({
    example: '/static/space-covers/futbol.jpg',
    description: 'Imagen de portada sugerida según el deporte.',
  })
  presentationImageUrl!: string;
}

/** Respuesta de POST /admin/establishments. */
export class CreatedEstablishmentResponseDto extends EstablishmentResponseDto {
  @ApiProperty({ type: CreatedEstablishmentDefaultSpaceDto })
  defaultSpace!: CreatedEstablishmentDefaultSpaceDto;

  @ApiProperty({
    description: 'Membresía owner creada junto con la sede.',
  })
  owner!: {
    membershipId: string;
    userId: string;
    status: string;
    groups: string[];
  };
}