import { Module, forwardRef } from '@nestjs/common';
import { AUTHZ_PERMISSION_RESOLVER } from '@/common/authz/authorization.types';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import { AuthzModule } from '@/common/authz/authz.module';
import { PermissionResolver } from '@/common/authz/permission-resolver.service';
import { AuthModule } from '@/modules/auth/auth.module';
import { AdminUsersController } from './users.controller';
import { MyProfileController } from './my-profile.controller';
import { MyProfileService } from './my-profile.service';
import { UserStatusService } from './user-status.service';
import { UsersService } from './users.service';

@Module({
  imports: [AuthzModule, forwardRef(() => AuthModule)],
  controllers: [AdminUsersController, MyProfileController],
  providers: [
    UsersService,
    UserStatusService,
    MyProfileService,
    AuthorizationGuard,
    {
      provide: AUTHZ_PERMISSION_RESOLVER,
      useExisting: PermissionResolver,
    },
  ],
  exports: [UsersService, UserStatusService],
})
export class UsersModule {}