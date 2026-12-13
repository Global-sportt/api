import { SubscriptionConsentType } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { AppLogger } from '@/common/logging/app-logger.service';
import type { PrismaService } from '@/prisma/prisma.service';
import {
  consentView,
  logSubscriptionEvent,
  requireSubscription,
  SUBSCRIPTION_INCLUDE,
  subscriptionView,
} from './subscriptions.support';
import type { ConsentStateView, SubscriptionView } from './subscriptions.types';

/**
 * Whether the current provider issues tokenized references we can store. The
 * verified DaviPay contract (checkout session + confirmation webhook) does not,
 * so the payment-method endpoint answers 501 instead of inventing a call.
 */
const PROVIDER_TOKENIZATION_SUPPORTED = false;

/**
 * Consentimientos de la suscripción: los de datos (referencia tokenizada y
 * dígitos enmascarados) y el de cobro automático, que es independiente.
 *
 * Revocar un consentimiento de datos borra lo que protegía: un consentimiento
 * revocado no puede dejar un token ni unos dígitos guardados.
 */
export class SubscriptionConsentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly logger: AppLogger,
  ) {}

  /** `GET .../consents`: which data consents are currently granted. */
  async listConsents(
    establishmentId: string,
  ): Promise<Record<'storedReference' | 'maskedCardData', ConsentStateView>> {
    const subscription = await requireSubscription(this.prisma, establishmentId);
    return consentView(subscription.consents);
  }

  /** Grants one data consent. Repeating it returns the current state. */
  async grantConsent(
    establishmentId: string,
    actorId: string,
    type: SubscriptionConsentType,
    now: Date = new Date(),
  ): Promise<ConsentStateView> {
    const subscription = await requireSubscription(this.prisma, establishmentId);
    const active = subscription.consents.find(
      (consent) => consent.type === type && consent.revokedAt === null,
    );

    if (active) {
      return {
        granted: true,
        grantedAt: active.grantedAt.toISOString(),
        revokedAt: null,
      };
    }

    const created = await this.prisma.subscriptionConsent.create({
      data: {
        subscriptionId: subscription.id,
        type,
        grantedByUserId: actorId,
        grantedAt: now,
      },
    });

    await logSubscriptionEvent(this.prisma, subscription.id, 'consent_granted', actorId, {
      type,
    });

    return {
      granted: true,
      grantedAt: created.grantedAt.toISOString(),
      revokedAt: null,
    };
  }

  /**
   * Revokes a data consent and erases whatever it was protecting: a revoked
   * consent must not leave a stored token or masked digits behind.
   */
  async revokeConsent(
    establishmentId: string,
    actorId: string,
    type: SubscriptionConsentType,
    now: Date = new Date(),
  ): Promise<ConsentStateView> {
    const subscription = await requireSubscription(this.prisma, establishmentId);
    const active = subscription.consents.find(
      (consent) => consent.type === type && consent.revokedAt === null,
    );

    if (!active) {
      throw new AppError(
        404,
        'CONSENT_NOT_GRANTED',
        'Ese consentimiento no está vigente.',
      );
    }

    const revoked = await this.prisma.$transaction(async (tx) => {
      const row = await tx.subscriptionConsent.update({
        where: { id: active.id },
        data: { revokedAt: now, revokedByUserId: actorId },
      });

      await tx.subscription.update({
        where: { id: subscription.id },
        data:
          type === SubscriptionConsentType.stored_reference
            ? { providerTokenRef: null }
            : { maskedCard: null },
      });

      return row;
    });

    await logSubscriptionEvent(this.prisma, subscription.id, 'consent_revoked', actorId, {
      type,
    });

    return {
      granted: false,
      grantedAt: revoked.grantedAt.toISOString(),
      revokedAt: revoked.revokedAt?.toISOString() ?? now.toISOString(),
    };
  }

  /** Grants the revocable automatic-charge consent (independent of data). */
  async grantAutoChargeConsent(
    establishmentId: string,
    actorId: string,
    now: Date = new Date(),
  ): Promise<SubscriptionView> {
    const subscription = await requireSubscription(this.prisma, establishmentId);

    // One consent: repeating the grant keeps the original date and does not
    // write a second event.
    if (
      subscription.autoChargeConsentAt !== null &&
      subscription.autoChargeRevokedAt === null
    ) {
      return subscriptionView(subscription);
    }

    const updated = await this.prisma.subscription.update({
      where: { id: subscription.id },
      data: { autoChargeConsentAt: now, autoChargeRevokedAt: null },
      include: SUBSCRIPTION_INCLUDE,
    });

    await logSubscriptionEvent(
      this.prisma,
      subscription.id,
      'auto_charge_consent_granted',
      actorId,
    );

    return subscriptionView(updated);
  }

  /** Revokes automatic charging without touching the subscription itself. */
  async revokeAutoChargeConsent(
    establishmentId: string,
    actorId: string,
    now: Date = new Date(),
  ): Promise<SubscriptionView> {
    const subscription = await requireSubscription(this.prisma, establishmentId);

    const updated = await this.prisma.subscription.update({
      where: { id: subscription.id },
      data: { autoChargeRevokedAt: now },
      include: SUBSCRIPTION_INCLUDE,
    });

    await logSubscriptionEvent(
      this.prisma,
      subscription.id,
      'auto_charge_consent_revoked',
      actorId,
    );

    return subscriptionView(updated);
  }

  /**
   * Stores a tokenized reference and/or masked digits. It requires the matching
   * consent first and a provider that actually issues tokenized references;
   * DaviPay does not, so this returns 501 instead of calling an invented API.
   */
  async attachPaymentMethod(
    establishmentId: string,
    actorId: string,
    input: { tokenReference?: string; maskedCard?: string },
    now: Date = new Date(),
  ): Promise<never> {
    const subscription = await requireSubscription(this.prisma, establishmentId);
    const consents = consentView(subscription.consents);

    if (input.tokenReference && !consents.storedReference.granted) {
      throw new AppError(
        403,
        'CONSENT_REQUIRED',
        'Falta el consentimiento para almacenar la referencia tokenizada.',
      );
    }
    if (input.maskedCard && !consents.maskedCardData.granted) {
      throw new AppError(
        403,
        'CONSENT_REQUIRED',
        'Falta el consentimiento para almacenar datos enmascarados.',
      );
    }
    if (!input.tokenReference && !input.maskedCard) {
      throw new AppError(
        400,
        'PAYMENT_METHOD_EMPTY',
        'Envía una referencia tokenizada o los dígitos enmascarados.',
      );
    }

    if (!PROVIDER_TOKENIZATION_SUPPORTED) {
      this.logger.raw.info(
        {
          event: 'subscription_tokenization_unsupported',
          establishmentId,
          actorId,
          consentIds: subscription.consents.map((consent) => consent.id),
          now: now.toISOString(),
        },
        'subscription_tokenization_unsupported',
      );
      throw new AppError(
        501,
        'PROVIDER_TOKENIZATION_UNSUPPORTED',
        'DaviPay no emite todavía referencias tokenizadas: no hay contrato para guardar el método.',
      );
    }

    throw new AppError(501, 'NOT_IMPLEMENTED', 'No implementado.');
  }
}
