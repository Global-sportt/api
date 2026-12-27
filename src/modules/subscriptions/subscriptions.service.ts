import { Inject, Injectable, Optional } from '@nestjs/common';
import { SubscriptionConsentType } from '@prisma/client';
import { AppLogger } from '@/common/logging/app-logger.service';
import { AppConfigService } from '@/config/app-config.service';
import {
  PAYMENT_GATEWAY,
  type PaymentGateway,
} from '@/modules/card-payments/gateway/payment-gateway.types';
import { PrismaService } from '@/prisma/prisma.service';
import type { Periodicity } from './plan-catalog';
import { SubscriptionBillingService } from './subscriptions-billing.service';
import { SubscriptionCatalogService } from './subscriptions-catalog.service';
import { SubscriptionConfirmationsService } from './subscriptions-confirmations.service';
import { SubscriptionConsentService } from './subscriptions-consents.service';
import { SubscriptionLifecycleService } from './subscriptions-lifecycle.service';
import { SubscriptionPaymentsService } from './subscriptions-payments.service';
import {
  systemClock,
  type ChargeClock,
} from './subscriptions-daily-attempt';
import type {
  ConsentStateView,
  DailyBillingOptions,
  DailyBillingSummary,
  PlanCatalogView,
  PlanView,
  PublicPlanCatalogView,
  SubscriptionCheckoutView,
  SubscriptionConfirmationResult,
  SubscriptionView,
  UpgradeQuoteView,
} from './subscriptions.types';

/**
 * Mitad de la fachada dedicada a los consentimientos y al método de pago.
 *
 * El presupuesto de arquitectura admite 15 métodos declarados por clase y la
 * fachada tiene que conservar los 16 públicos que ya usan los controladores, el
 * cron y `scripts/subscriptions-daily.ts`. Las delegaciones de consentimientos
 * viven en esta clase base para que ninguna de las dos cruce el límite sin
 * cambiar la superficie: quien recibe `SubscriptionsService` sigue llamando a
 * los mismos métodos con los mismos argumentos.
 */
abstract class SubscriptionConsentFacade {
  protected constructor(protected readonly consents: SubscriptionConsentService) {}

  /** `GET .../consents`: which data consents are currently granted. */
  listConsents(
    establishmentId: string,
  ): Promise<Record<'storedReference' | 'maskedCardData', ConsentStateView>> {
    return this.consents.listConsents(establishmentId);
  }

  /** Grants one data consent. Repeating it returns the current state. */
  grantConsent(
    establishmentId: string,
    actorId: string,
    type: SubscriptionConsentType,
    now?: Date,
  ): Promise<ConsentStateView> {
    return this.consents.grantConsent(establishmentId, actorId, type, now);
  }

  /** Revokes a data consent and erases whatever it was protecting. */
  revokeConsent(
    establishmentId: string,
    actorId: string,
    type: SubscriptionConsentType,
    now?: Date,
  ): Promise<ConsentStateView> {
    return this.consents.revokeConsent(establishmentId, actorId, type, now);
  }

  /** Grants the revocable automatic-charge consent (independent of data). */
  grantAutoChargeConsent(
    establishmentId: string,
    actorId: string,
    now?: Date,
  ): Promise<SubscriptionView> {
    return this.consents.grantAutoChargeConsent(establishmentId, actorId, now);
  }

  /** Revokes automatic charging without touching the subscription itself. */
  revokeAutoChargeConsent(
    establishmentId: string,
    actorId: string,
    now?: Date,
  ): Promise<SubscriptionView> {
    return this.consents.revokeAutoChargeConsent(establishmentId, actorId, now);
  }

  /** Stores a tokenized reference and/or masked digits; DaviPay answers 501. */
  attachPaymentMethod(
    establishmentId: string,
    actorId: string,
    input: { tokenReference?: string; maskedCard?: string },
    now?: Date,
  ): Promise<never> {
    return this.consents.attachPaymentMethod(establishmentId, actorId, input, now);
  }
}

/**
 * Subscription lifecycle of an establishment.
 *
 * The venue keeps one subscription (`establishment_id` is unique) and every
 * cycle is a `SubscriptionPeriod`; charges are attempts against a period or an
 * upgrade quote. Only a verified gateway confirmation moves money or the plan:
 * `pending` never pauses, a definitive rejection pauses and applies the Free
 * limits, and a confirmed payment restores the contracted plan.
 *
 * The plan *identity* belongs to the plans CU; this service only stores the
 * contracted `planId` and never rewrites `establishments.plan_id`.
 *
 * Each flow lives in its own service; this facade keeps the single public
 * surface that controllers, the daily cron and `scripts/subscriptions-daily.ts`
 * already call.
 */
@Injectable()
export class SubscriptionsService extends SubscriptionConsentFacade {
  private readonly catalog: SubscriptionCatalogService;
  private readonly lifecycle: SubscriptionLifecycleService;
  private readonly payments: SubscriptionPaymentsService;
  private readonly confirmations: SubscriptionConfirmationsService;
  private readonly billing: SubscriptionBillingService;

  constructor(
    prisma: PrismaService,
    config: AppConfigService,
    logger: AppLogger,
    @Inject(PAYMENT_GATEWAY) gateway: PaymentGateway,
    /** Reloj real e inyectable del intento diario (gracia, reserva y lease). */
    @Optional() clock: ChargeClock = systemClock,
  ) {
    super(new SubscriptionConsentService(prisma, logger));
    this.catalog = new SubscriptionCatalogService(prisma);
    this.lifecycle = new SubscriptionLifecycleService(prisma, config, gateway);
    this.payments = new SubscriptionPaymentsService(prisma, config, gateway);
    this.confirmations = new SubscriptionConfirmationsService(
      prisma,
      config,
      logger,
      gateway,
    );
    this.billing = new SubscriptionBillingService(prisma, config, logger, gateway, clock);
  }

  /** `GET /subscriptions/plans`: commercial catalogue with prices, limits and benefits. */
  listPlans(): Promise<PlanCatalogView> {
    return this.catalog.listPlans();
  }

  /** `GET /subscriptions/plans/:planId`: detalle comercial de un plan. */
  getPlan(planId: string): Promise<PlanView> {
    return this.catalog.getPlan(planId);
  }

  /** `GET /public/plans`: catálogo comercial sin sesión para el sitio. */
  publicCatalog(): Promise<PublicPlanCatalogView> {
    return this.catalog.publicCatalog();
  }

  /** `GET /establishments/:id/subscription`: current plan and short history. */
  getCurrent(establishmentId: string): Promise<SubscriptionView> {
    return this.lifecycle.getCurrent(establishmentId);
  }

  /**
   * `POST .../upgrade-quote`: quotes the pro-rated difference for the rest of
   * the cycle. It never charges: the client must confirm the quote explicitly.
   */
  quoteUpgrade(
    establishmentId: string,
    actorId: string,
    planId: string,
    now?: Date,
  ): Promise<UpgradeQuoteView> {
    return this.lifecycle.quoteUpgrade(establishmentId, actorId, planId, now);
  }

  /**
   * `POST .../downgrade`: schedules the change for the next cycle. Downgrading
   * to `free` also cancels the renewal; the current cycle keeps its plan.
   */
  scheduleDowngrade(
    establishmentId: string,
    actorId: string,
    planId: string,
    now?: Date,
  ): Promise<SubscriptionView> {
    return this.lifecycle.scheduleDowngrade(establishmentId, actorId, planId, now);
  }

  /**
   * `POST .../subscription`: first contract. Opens a checkout session for the
   * first period; the plan stays Free until the gateway confirms the payment.
   */
  start(
    establishmentId: string,
    actorId: string,
    input: { planId: string; periodicity: Periodicity },
    now?: Date,
  ): Promise<SubscriptionCheckoutView> {
    return this.payments.start(establishmentId, actorId, input, now);
  }

  /**
   * `POST .../payment-session`: checkout for the outstanding period. It reuses
   * a live session; after a definitive rejection it opens the next attempt on
   * the same period after a rejection.
   */
  createPaymentSession(
    establishmentId: string,
    actorId: string,
    now?: Date,
    expectedPeriodId?: string,
  ): Promise<SubscriptionCheckoutView> {
    return this.payments.createPaymentSession(establishmentId, actorId, now, expectedPeriodId);
  }

  /**
   * `POST .../upgrade`: turns a quote into a charge. It requires the explicit
   * `confirmed: true` and never applies the plan here: the webhook does that
   * once the provider confirms the money.
   */
  confirmUpgrade(
    establishmentId: string,
    actorId: string,
    quoteId: string,
    confirmed: boolean,
    now?: Date,
  ): Promise<SubscriptionCheckoutView> {
    return this.lifecycle.confirmUpgrade(
      establishmentId,
      actorId,
      quoteId,
      confirmed,
      now,
    );
  }

  /**
   * Gateway confirmation. The signature is verified by the gateway adapter
   * before this method; the charge row is locked inside the transaction so a
   * retried webhook is acknowledged instead of applied twice.
   */
  handleConfirmation(
    payload: Record<string, unknown>,
    now?: Date,
  ): Promise<SubscriptionConfirmationResult> {
    return this.confirmations.handleConfirmation(payload, now);
  }

  /** Renovación con una obligación por ciclo y reintentos espaciados. */
  runDailyBilling(
    now?: Date,
    options?: DailyBillingOptions,
  ): Promise<DailyBillingSummary> {
    return this.billing.runDailyBilling(now, options);
  }
}
