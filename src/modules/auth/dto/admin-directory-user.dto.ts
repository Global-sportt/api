import { ApiProperty } from '@nestjs/swagger';
import type { PublicUser } from '@/modules/users/users.service';

/** Listado de plataforma: metadatos de cuenta sin datos de identidad sensibles. */
export class AdminDirectoryUserDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'email' })
  email!: string;

  @ApiProperty({ enum: ['active', 'suspended', 'deleted'] })
  status!: string;

  @ApiProperty()
  emailVerified!: boolean;

  @ApiProperty({ nullable: true })
  displayName!: string | null;

  @ApiProperty({ nullable: true })
  avatarUrl!: string | null;

  @ApiProperty({ example: 'es-CO' })
  locale!: string;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;

  static from(user: PublicUser): AdminDirectoryUserDto {
    return {
      id: user.id,
      email: user.email,
      status: user.status,
      emailVerified: user.emailVerified,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl,
      locale: user.locale,
      createdAt: user.createdAt,
    };
  }
}