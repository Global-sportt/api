import { Module } from '@nestjs/common';
import { AUTHZ_PERMISSION_RESOLVER } from '../../common/authz/authorization.types';
import { AuthorizationGuard } from '../../common/authz/authorization.guard';
import { AuthzModule } from '../../common/authz/authz.module';
import { PermissionResolver } from '../../common/authz/permission-resolver.service';
import { AdminUsersController } from './users.controller';
import { UserStatusService } from './user-status.service';
import { UsersService } from './users.service';

@Module({
  imports: [AuthzModule],
  controllers: [AdminUsersController],
  providers: [
    UsersService,
    UserStatusService,
    AuthorizationGuard,
    {
      provide: AUTHZ_PERMISSION_RESOLVER,
      useExisting: PermissionResolver,
    },
  ],
  exports: [UsersService, UserStatusService],
})
export class UsersModule {}
