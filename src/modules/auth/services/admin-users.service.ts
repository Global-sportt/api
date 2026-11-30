import { Injectable } from '@nestjs/common';
import { AuthEventType, UserStatus } from '@prisma/client';
import { PermissionResolver } from '../../../common/authz/permission-resolver.service';
import { AppError } from '../../../common/errors/app-error';
import type { RequestMetadata } from '../../../common/http/request-metadata';
import { UsersService, type PublicUser } from '../../users/users.service';
import { AuthEventsService } from './auth-events.service';
import { PasswordService } from './password.service';
import { SessionService } from './session.service';

@Injectable()
export class AdminUsersService {
  constructor(
    private readonly permissions: PermissionResolver,
    private readonly users: UsersService,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
    private readonly events: AuthEventsService,
  ) {}

  async list(actorUserId: string): Promise<PublicUser[]> {
    await this.assertMaster(actorUserId);
    return this.users.listDirectory();
  }

  async setPassword(
    actorUserId: string,
    userId: string,
    password: string,
    meta: RequestMetadata,
  ): Promise<{ message: string }> {
    await this.assertMaster(actorUserId);
    const user = await this.users.findById(userId);
    if (!user || user.status === UserStatus.deleted) {
      throw new AppError(404, 'USER_NOT_FOUND', 'No encontramos ese usuario.');
    }

    this.passwords.assertPolicy(password, {
      email: user.email,
      displayName: user.profile?.displayName ?? undefined,
    });
    const passwordHash = await this.passwords.hash(password);
    await this.users.setPassword(user.id, passwordHash);
    const revokedSessions = await this.sessions.revokeAllForUser(user.id);

    await this.events.record({
      type: AuthEventType.password_changed,
      userId: user.id,
      identifier: user.email,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      userAgent: meta.userAgent,
      metadata: {
        adminReset: true,
        actorUserId,
        revokedSessions,
      },
    });

    return {
      message:
        'Contraseña actualizada. Cerramos las sesiones de esa cuenta.',
    };
  }

  private async assertMaster(actorUserId: string): Promise<void> {
    const resolved = await this.permissions.resolve(actorUserId);
    if (!resolved.isPlatformAdmin) {
      throw new AppError(
        403,
        'PLATFORM_ADMIN_REQUIRED',
        'Solo el maestro puede administrar contraseñas.',
      );
    }
  }
}
