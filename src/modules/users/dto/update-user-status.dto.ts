import { ApiProperty } from '@nestjs/swagger';
import { UserStatus } from '@prisma/client';
import { IsIn } from 'class-validator';

/**
 * Target states of the user blocking endpoints.
 *
 * `deleted` is intentionally excluded: it is an administrative tombstone, not
 * a state that can be selected through `user:block`. The service repeats the
 * check so direct callers get the same 400 contract.
 */
export const USER_BLOCK_STATUSES = [
  UserStatus.active,
  UserStatus.suspended,
] as const;

export type UserBlockStatus = (typeof USER_BLOCK_STATUSES)[number];

export class UpdateUserStatusDto {
  @ApiProperty({
    enum: USER_BLOCK_STATUSES,
    example: UserStatus.suspended,
    description: 'Estado destino: activo (reactivar) o suspendido (bloquear).',
  })
  @IsIn(USER_BLOCK_STATUSES)
  status!: UserBlockStatus;
}

export class UserStatusResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'staff@example.com' })
  email!: string;

  @ApiProperty({ nullable: true, example: 'Ana Pérez' })
  displayName!: string | null;

  @ApiProperty({ enum: USER_BLOCK_STATUSES, example: UserStatus.suspended })
  status!: UserBlockStatus;
}

export class MembershipUserStatusResponseDto {
  @ApiProperty({ format: 'uuid' })
  membershipId!: string;

  @ApiProperty({ format: 'uuid' })
  userId!: string;

  @ApiProperty({ enum: USER_BLOCK_STATUSES, example: UserStatus.suspended })
  status!: UserBlockStatus;
}
