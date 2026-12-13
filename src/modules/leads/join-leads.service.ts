import { Injectable } from '@nestjs/common';
import { AppError } from '@/common/errors/app-error';
import type { RequestMetadata } from '@/common/http/request-metadata';
import { AppLogger } from '@/common/logging/app-logger.service';
import { hashIdentifier } from '@/common/utils/crypto.util';
import { AppConfigService } from '@/config/app-config.service';
import { MailTransport } from '@/modules/auth/services/mail-transport.service';
import type { JoinLeadDto } from './dto/join-lead.dto';
import {
  JOIN_LEAD_DUPLICATE_WINDOW_MS,
  JOIN_LEAD_MAX_TRACKED_FINGERPRINTS,
} from './join-lead.constants';
import { buildJoinLeadNotification } from './join-lead-notification';
import { readLeadSettings } from './lead-settings';

/** Mensaje público; no depende de si el envío fue nuevo o repetido. */
export const JOIN_LEAD_ACCEPTED_MESSAGE =
  'Recibimos tu solicitud de sede. Te escribiremos al contacto que dejaste.';

/**
 * Captación de sedes desde el formulario público `/unete`.
 *
 * Reglas que sostienen el contrato con el sitio:
 *  - el destinatario de negocio se lee solo de la configuración del servidor
 *    (`LEADS_NOTIFY_TO`); el cliente nunca elige a quién se notifica;
 *  - sin destinatario o sin transporte de correo la petición falla (503) en vez
 *    de responder «recibida» y perder la solicitud;
 *  - el consentimiento se acepta solo con la versión vigente del aviso;
 *  - los datos personales se registran como hash, nunca en claro.
 */
@Injectable()
export class JoinLeadsService {
  private readonly recentFingerprints = new Map<string, number>();

  constructor(
    private readonly config: AppConfigService,
    private readonly transport: MailTransport,
    private readonly logger: AppLogger,
  ) {}

  async submit(dto: JoinLeadDto, meta: RequestMetadata): Promise<void> {
    const settings = readLeadSettings(this.config.env);

    if (settings.recipients.length === 0) {
      this.logger.raw.error(
        { event: 'join_lead_not_configured', traceId: meta.requestId },
        'join_lead_not_configured',
      );
      throw new AppError(
        503,
        'LEAD_NOTIFICATIONS_NOT_CONFIGURED',
        'El envío de solicitudes no está disponible por ahora.',
      );
    }

    if (dto.consentVersion !== settings.consentVersion) {
      throw new AppError(
        400,
        'CONSENT_VERSION_UNSUPPORTED',
        'La autorización de tratamiento de datos cambió. Recarga la página e inténtalo de nuevo.',
      );
    }

    const fingerprint = this.fingerprint(dto);
    const emailHash = this.hash(dto.contactEmail);

    if (this.isRecent(fingerprint)) {
      this.logger.raw.info(
        {
          event: 'join_lead_duplicate',
          emailHash,
          source: dto.source,
          traceId: meta.requestId,
        },
        'join_lead_duplicate',
      );
      return;
    }

    const notification = buildJoinLeadNotification(dto, {
      receivedAt: new Date(),
      traceId: meta.requestId,
    });

    await this.transport.deliverStrict(
      { to: settings.recipients.join(', '), ...notification, images: [] },
      {
        notConfigured: 'LEAD_NOTIFICATIONS_NOT_CONFIGURED',
        failed: 'LEAD_NOTIFICATION_FAILED',
        failedMessage:
          'No pudimos registrar la solicitud. Intenta de nuevo en unos minutos.',
      },
    );

    this.remember(fingerprint);
    this.logger.raw.info(
      {
        event: 'join_lead_received',
        emailHash,
        ipHash: meta.ipHash,
        source: dto.source,
        sports: dto.sports.length,
        recipients: settings.recipients.length,
        traceId: meta.requestId,
      },
      'join_lead_received',
    );
  }

  private hash(value: string): string {
    return hashIdentifier(value, this.config.env.PII_HASH_SECRET);
  }

  /**
   * Huella del envío: dos solicitudes idénticas seguidas no vuelven a enviar
   * correo (evita usar el formulario como repetidor contra el buzón de
   * negocio), pero la primera respuesta fue real, así que se acepta igual.
   *
   * Incluye la ciudad, los deportes y el nombre de contacto normalizados: dos
   * solicitudes del mismo negocio para sedes, deportes o contactos distintos
   * son solicitudes distintas y no deben descartarse como duplicadas.
   *
   * Se serializa como JSON y no uniendo con un separador: los valores son
   * texto libre, así que `'Club Norte|Bogotá'` + `'Medellín'` y `'Club Norte'`
   * + `'Bogotá|Medellín'` colisionarían al concatenarse y un envío legítimo
   * quedaría descartado como duplicado. El arreglo de deportes se ordena para
   * que el orden de elección no cambie la huella.
   */
  private fingerprint(dto: JoinLeadDto): string {
    const parts: Array<string | string[]> = [
      normalizeFingerprintPart(dto.contactEmail),
      normalizeFingerprintPart(dto.contactPhone),
      normalizeFingerprintPart(dto.businessName),
      normalizeFingerprintPart(dto.city),
      [...dto.sports]
        .map(normalizeFingerprintPart)
        .sort((a, b) => a.localeCompare(b, 'es-CO')),
      normalizeFingerprintPart(dto.contactName),
    ];

    return this.hash(JSON.stringify(parts));
  }

  private isRecent(fingerprint: string): boolean {
    const expiresAt = this.recentFingerprints.get(fingerprint);
    if (!expiresAt) return false;
    if (expiresAt <= Date.now()) {
      this.recentFingerprints.delete(fingerprint);
      return false;
    }
    return true;
  }

  private remember(fingerprint: string): void {
    if (this.recentFingerprints.size >= JOIN_LEAD_MAX_TRACKED_FINGERPRINTS) {
      this.prune();
    }
    this.recentFingerprints.set(
      fingerprint,
      Date.now() + JOIN_LEAD_DUPLICATE_WINDOW_MS,
    );
  }

  /** Descarta huellas vencidas y, si aún no cabe, las más antiguas. */
  private prune(): void {
    const now = Date.now();
    for (const [key, expiresAt] of this.recentFingerprints) {
      if (expiresAt <= now) this.recentFingerprints.delete(key);
    }

    const overflow =
      this.recentFingerprints.size - JOIN_LEAD_MAX_TRACKED_FINGERPRINTS + 1;
    if (overflow <= 0) return;

    let removed = 0;
    for (const key of this.recentFingerprints.keys()) {
      this.recentFingerprints.delete(key);
      removed += 1;
      if (removed >= overflow) break;
    }
  }
}

/**
 * Normaliza una parte de la huella: recorta, colapsa espacios y unifica
 * mayúsculas, para que «Medellín» y « medellín » cuenten como lo mismo.
 */
function normalizeFingerprintPart(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}
