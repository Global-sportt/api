import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { MembershipStatus, PermissionScope } from '@prisma/client';
import { IsOptional, IsUUID } from 'class-validator';
import {
  SESSION_ROLES,
  type SessionRole,
} from '@/common/authz/permission-resolver.service';

/** Optional tenant context for the permission projection. */
export class PermissionsQueryDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Sede activa. Sin este parámetro se devuelven solo los permisos globales.',
  })
  @IsOptional()
  @IsUUID()
  establishmentId?: string;
}

/**
 * Snapshot de capacidades para la UI. No contiene identidad ni secretos; los
 * clientes lo usan como puerta de presentación, nunca como autorización.
 */
export class PermissionsSnapshotDto {
  @ApiProperty({
    description:
      'Hash estable del contenido. Cambia cuando cambian rol, estado, sede o permisos.',
    example: 'sha256:9f2c...',
  })
  version!: string;

  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Sede consultada; null en el contexto global.',
  })
  establishmentId!: string | null;

  @ApiProperty({
    enum: SESSION_ROLES,
    description: 'Rol de presentación en la sede activa.',
  })
  role!: SessionRole;

  @ApiProperty({
    nullable: true,
    enum: MembershipStatus,
    description: 'Estado de la membresía; null si no hay membresía.',
  })
  membershipStatus!: MembershipStatus | null;

  @ApiProperty({
    description:
      'Indica si el principal es platform-admin. No sustituye a los códigos.',
  })
  isPlatformAdmin!: boolean;

  @ApiProperty({
    type: 'object',
    additionalProperties: {
      type: 'string',
      enum: Object.values(PermissionScope),
    },
    description: 'Mapa código → alcance efectivo (own | establishment | platform).',
  })
  permissions!: Record<string, PermissionScope>;
}
