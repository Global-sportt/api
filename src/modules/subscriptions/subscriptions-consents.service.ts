import { SubscriptionConsentType } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { AppLogger } from '@/common/logging/app-logger.service';
import type { PrismaService } from '@/prisma/prisma.service';
import {
  consentView,
  isUniqueViolation,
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

/** Fila de consentimiento tal como la lee la suscripción. */
interface ConsentRecord {
  id: string;
  type: SubscriptionConsentType;
  grantedAt: Date;
  revokedAt: Date | null;
}

/** El consentimiento vigente de un tipo: como mucho uno (índice parcial). */
function activeConsent(
  consents: readonly ConsentRecord[],
  type: SubscriptionConsentType,
): ConsentRecord | undefined {
  return consents.find(
    (consent) => consent.type === type && consent.revokedAt === null,
  );
}

/** Estado publicado de un consentimiento ya vigente. */
function grantedConsentView(consent: { grantedAt: Date }): ConsentStateView {
  return {
    granted: true,
    grantedAt: consent.grantedAt.toISOString(),
    revokedAt: null,
  };
}

/**
 * Relee de la base el consentimiento que ganó la carrera. Va fuera de la
 * transacción perdedora a propósito: PostgreSQL aborta la transacción en el
 * 23505 y cualquier lectura posterior dentro de ella respondería 25P02.
 */
async function readActiveConsent(
  prisma: PrismaService,
  subscriptionId: string,
  type: SubscriptionConsentType,
): Promise<ConsentRecord | null> {
  return prisma.subscriptionConsent.findFirst({
    where: { subscriptionId, type, revokedAt: null },
    orderBy: { grantedAt: 'desc' },
    select: { id: true, type: true, grantedAt: true, revokedAt: true },
  });
}

/**
 * El cobro automático está concedido mientras la última concesión no haya sido
 * revocada; es el mismo criterio que publica `subscriptionView`.
 */
function isAutoChargeGranted(subscription: {
  autoChargeConsentAt: Date | null;
  autoChargeRevokedAt: Date | null;
}): boolean {
  return (
    subscription.autoChargeConsentAt !== null &&
    subscription.autoChargeRevokedAt === null
  );
}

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

  /**
   * Grants one data consent. Repeating it returns the current state.
   *
   * Concession and its audit entry share the transaction: a consent without
   * its `consent_granted` event would be an unexplained write. The partial
   * unique index (`subscription_consents_single_active_key`) is the concurrency
   * guard: of two simultaneous grants only one inserts, and the loser answers
   * the winner's consent instead of opening a second one.
   */
  async grantConsent(
    establishmentId: string,
    actorId: string,
    type: SubscriptionConsentType,
    now: Date = new Date(),
  ): Promise<ConsentStateView> {
    const subscription = await requireSubscription(this.prisma, establishmentId);
    const active = activeConsent(subscription.consents, type);

    if (active) {
      return grantedConsentView(active);
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        const created = await tx.subscriptionConsent.create({
          data: {
            subscriptionId: subscription.id,
            type,
            grantedByUserId: actorId,
            grantedAt: now,
          },
        });

        await logSubscriptionEvent(
          tx,
          subscription.id,
          'consent_granted',
          actorId,
          { type },
        );

        return grantedConsentView(created);
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;

      const winner = await readActiveConsent(this.prisma, subscription.id, type);
      if (!winner) throw error;
      return grantedConsentView(winner);
    }
  }

  /**
   * Revokes a data consent and erases whatever it was protecting: a revoked
   * consent must not leave a stored token or masked digits behind.
   *
   * The revoke is claimed with a conditional update, so two simultaneous
   * requests cannot revoke twice: only the one that finds the row still active
   * erases the data and writes the audit entry.
   */
  async revokeConsent(
    establishmentId: string,
    actorId: string,
    type: SubscriptionConsentType,
    now: Date = new Date(),
  ): Promise<ConsentStateView> {
    const subscription = await requireSubscription(this.prisma, establishmentId);
    const active = activeConsent(subscription.consents, type);

    if (!active) {
      throw new AppError(
        404,
        'CONSENT_NOT_GRANTED',
        'Ese consentimiento no está vigente.',
      );
    }

    const revokedAt = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.subscriptionConsent.updateMany({
        where: { id: active.id, revokedAt: null },
        data: { revokedAt: now, revokedByUserId: actorId },
      });

      if (count === 0) {
        throw new AppError(
          404,
          'CONSENT_NOT_GRANTED',
          'Ese consentimiento ya no está vigente.',
        );
      }

      await tx.subscription.update({
        where: { id: subscription.id },
        data:
          type === SubscriptionConsentType.stored_reference
            ? { providerTokenRef: null }
            : { maskedCard: null },
      });

      await logSubscriptionEvent(tx, subscription.id, 'consent_revoked', actorId, {
        type,
      });

      return now;
    });

    return {
      granted: false,
      grantedAt: active.grantedAt.toISOString(),
      revokedAt: revokedAt.toISOString(),
    };
  }

  /**
   * Grants the revocable automatic-charge consent (independent of data).
   *
   * The grant is one conditional write plus its audit entry in the same
   * transaction, so two simultaneous grants keep the first date and write a
   * single event; the loser returns the winner's state.
   */
  async grantAutoChargeConsent(
    establishmentId: string,
    actorId: string,
    now: Date = new Date(),
  ): Promise<SubscriptionView> {
    const subscription = await requireSubscription(this.prisma, establishmentId);

    // Already granted: repeating the grant keeps the original date and does not
    // write a second event.
    if (isAutoChargeGranted(subscription)) {
      return subscriptionView(subscription);
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.subscription.updateMany({
        where: {
          id: subscription.id,
          OR: [
            { autoChargeConsentAt: null },
            { autoChargeRevokedAt: { not: null } },
          ],
        },
        data: { autoChargeConsentAt: now, autoChargeRevokedAt: null },
      });

      if (count > 0) {
        await logSubscriptionEvent(
          tx,
          subscription.id,
          'auto_charge_consent_granted',
          actorId,
        );
      }

      return tx.subscription.findUniqueOrThrow({
        where: { id: subscription.id },
        include: SUBSCRIPTION_INCLUDE,
      });
    });

    return subscriptionView(updated);
  }

  /**
   * Revokes automatic charging without touching the subscription itself.
   *
   * Only the request that finds the consent granted moves the revocation date
   * and writes the event; a repeated or concurrent revoke leaves both alone.
   */
  async revokeAutoChargeConsent(
    establishmentId: string,
    actorId: string,
    now: Date = new Date(),
  ): Promise<SubscriptionView> {
    const subscription = await requireSubscription(this.prisma, establishmentId);

    const updated = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.subscription.updateMany({
        where: {
          id: subscription.id,
          autoChargeConsentAt: { not: null },
          autoChargeRevokedAt: null,
        },
        data: { autoChargeRevokedAt: now },
      });

      if (count > 0) {
        await logSubscriptionEvent(
          tx,
          subscription.id,
          'auto_charge_consent_revoked',
          actorId,
        );
      }

      return tx.subscription.findUniqueOrThrow({
        where: { id: subscription.id },
        include: SUBSCRIPTION_INCLUDE,
      });
    });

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
