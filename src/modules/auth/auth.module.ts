import { Module, forwardRef } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AppConfigService } from '@/config/app-config.service';
import { AuthzModule } from '@/common/authz/authz.module';
import { UsersModule } from '@/modules/users/users.module';
import { ResidenceCitiesController } from './residence-cities.controller';
import { AuthController } from './auth.controller';
import { SessionPermissionsController } from './session-permissions.controller';
import { WhatsAppAuthController } from './whatsapp-auth.controller';
import { AuthService } from './services/auth.service';
import { RegisterAccountService } from './services/register-account.service';
import { AuthEventsService } from './services/auth-events.service';
import { AuthCookiesService } from './services/auth-cookies.service';
import { MailerService } from './services/mailer.service';
import { MailTransport } from './services/mail-transport.service';
import { OAuthService } from './services/oauth.service';
import { PasswordService } from './services/password.service';
import { AdminUsersService } from './services/admin-users.service';
import { SessionService } from './services/session.service';
import { SessionPermissionsService } from './services/session-permissions.service';
import { TokenService } from './services/token.service';
import { VerificationTokenService } from './services/verification-token.service';
import { WhatsAppLoginService } from './services/whatsapp-login.service';
import { WhatsAppService } from './services/whatsapp.service';

@Module({
  imports: [
    forwardRef(() => UsersModule),
    AuthzModule,
    JwtModule.registerAsync({
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) => ({
        secret: config.env.JWT_ACCESS_SECRET,
        signOptions: {
          algorithm: 'HS256',
          issuer: config.env.JWT_ISSUER,
          audience: config.env.JWT_AUDIENCE,
        },
        verifyOptions: {
          algorithms: ['HS256'],
          issuer: config.env.JWT_ISSUER,
          audience: config.env.JWT_AUDIENCE,
        },
      }),
    }),
  ],
  controllers: [
    AuthController,
    SessionPermissionsController,
    ResidenceCitiesController,
    WhatsAppAuthController,
  ],
  providers: [
    AuthService,
    RegisterAccountService,
    AdminUsersService,
    AuthEventsService,
    AuthCookiesService,
    MailerService,
    MailTransport,
    OAuthService,
    PasswordService,
    SessionService,
    SessionPermissionsService,
    TokenService,
    VerificationTokenService,
    WhatsAppService,
    WhatsAppLoginService,
  ],
  exports: [
    TokenService,
    SessionService,
    AuthService,
    MailerService,
    MailTransport,
    AdminUsersService,
    // Portal onboarding: same password policy, verification token and audit
    // trail as `/auth/register`.
    PasswordService,
    VerificationTokenService,
    AuthEventsService,
    // Marketing reutiliza el transporte de WhatsApp para las campañas.
    WhatsAppService,
  ],
})
export class AuthModule {}
