import { Module } from '@nestjs/common';
import { AuthModule } from '@/modules/auth/auth.module';
import { JoinLeadsService } from './join-leads.service';
import { PublicJoinLeadsController } from './public-join-leads.controller';

/**
 * Captación: formulario público de sedes interesadas (`/unete` del sitio).
 *
 * Reutiliza el transporte de correo compartido (`MailTransport`, exportado por
 * `AuthModule`) en vez de abrir un segundo pool SMTP. No toca base de datos: la
 * solicitud se entrega por correo al buzón de negocio configurado en el
 * servidor.
 */
@Module({
  imports: [AuthModule],
  controllers: [PublicJoinLeadsController],
  providers: [JoinLeadsService],
  exports: [JoinLeadsService],
})
export class LeadsModule {}
