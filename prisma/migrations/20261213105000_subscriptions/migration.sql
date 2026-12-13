-- Suscripciones comerciales de la sede.
--
-- Un plan vigente por sede (`subscriptions.establishment_id` único). El
-- histórico vive en períodos, cargos, cotizaciones y eventos. No se guardan
-- datos de tarjeta: como mucho una referencia tokenizada del proveedor y los
-- últimos dígitos enmascarados, ambos detrás de consentimiento explícito.
--
-- Las FK a `establishments` y `users` se declaran aquí y no en `schema.prisma`
-- para no reescribir modelos que otro CU está tocando en paralelo; Prisma no
-- las conoce y no las elimina con `migrate diff`.

-- CreateEnum
CREATE TYPE "BillingPeriodicity" AS ENUM ('monthly', 'quarterly', 'yearly');
CREATE TYPE "SubscriptionStatus" AS ENUM ('pending_payment', 'active', 'paused', 'expired');
CREATE TYPE "SubscriptionPeriodStatus" AS ENUM ('pending', 'paid', 'failed', 'skipped');
CREATE TYPE "SubscriptionChargeStatus" AS ENUM ('pending', 'paid', 'paid_unmatched', 'declined', 'failed');
CREATE TYPE "SubscriptionConsentType" AS ENUM ('stored_reference', 'masked_card_data');
CREATE TYPE "SubscriptionQuoteStatus" AS ENUM ('pending', 'confirmed', 'expired');

-- CreateTable
CREATE TABLE "subscriptions" (
    "id" UUID NOT NULL,
    "establishment_id" UUID NOT NULL,
    "plan_id" TEXT NOT NULL,
    "status" "SubscriptionStatus" NOT NULL DEFAULT 'pending_payment',
    "periodicity" "BillingPeriodicity" NOT NULL,
    "price_minor" BIGINT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'COP',
    "current_period_start" TIMESTAMPTZ(6),
    "current_period_end" TIMESTAMPTZ(6),
    "next_charge_at" TIMESTAMPTZ(6),
    "auto_renew" BOOLEAN NOT NULL DEFAULT true,
    "auto_charge_consent_at" TIMESTAMPTZ(6),
    "auto_charge_revoked_at" TIMESTAMPTZ(6),
    "cancel_at_period_end" BOOLEAN NOT NULL DEFAULT false,
    "pending_plan_id" TEXT,
    "pending_plan_effective_at" TIMESTAMPTZ(6),
    "provider_token_ref" TEXT,
    "masked_card" TEXT,
    "paused_at" TIMESTAMPTZ(6),
    "last_failure_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "subscriptions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "subscriptions_establishment_id_key" ON "subscriptions"("establishment_id");
CREATE INDEX "subscriptions_status_next_charge_at_idx" ON "subscriptions"("status", "next_charge_at");

CREATE TABLE "subscription_periods" (
    "id" UUID NOT NULL,
    "subscription_id" UUID NOT NULL,
    "starts_at" TIMESTAMPTZ(6) NOT NULL,
    "ends_at" TIMESTAMPTZ(6) NOT NULL,
    "due_at" TIMESTAMPTZ(6) NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "currency" TEXT NOT NULL,
    "status" "SubscriptionPeriodStatus" NOT NULL DEFAULT 'pending',
    "paid_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "subscription_periods_pkey" PRIMARY KEY ("id")
);

-- Candado de idempotencia del proceso diario: un período por fecha de inicio.
CREATE UNIQUE INDEX "subscription_periods_subscription_id_starts_at_key" ON "subscription_periods"("subscription_id", "starts_at");
CREATE INDEX "subscription_periods_status_due_at_idx" ON "subscription_periods"("status", "due_at");

CREATE TABLE "subscription_charges" (
    "id" UUID NOT NULL,
    "subscription_id" UUID NOT NULL,
    "period_id" UUID,
    "quote_id" UUID,
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "reference" TEXT NOT NULL,
    "provider_ref" TEXT,
    "provider_transaction_id" TEXT,
    "status" "SubscriptionChargeStatus" NOT NULL DEFAULT 'pending',
    "provider_status" TEXT,
    "amount_minor" BIGINT NOT NULL,
    "currency" TEXT NOT NULL,
    "checkout_session_id" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "confirmed_at" TIMESTAMPTZ(6),
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "subscription_charges_pkey" PRIMARY KEY ("id")
);

-- Un solo cobro automático por período. Un reintento manual tras un rechazo
-- definitivo es un intento nuevo (`attempt`) sobre el mismo período.
CREATE UNIQUE INDEX "subscription_charges_period_id_attempt_key" ON "subscription_charges"("period_id", "attempt");
CREATE UNIQUE INDEX "subscription_charges_reference_key" ON "subscription_charges"("reference");
CREATE UNIQUE INDEX "subscription_charges_provider_ref_key" ON "subscription_charges"("provider_ref");
CREATE UNIQUE INDEX "subscription_charges_provider_transaction_id_key" ON "subscription_charges"("provider_transaction_id");
CREATE UNIQUE INDEX "subscription_charges_quote_id_key" ON "subscription_charges"("quote_id");
CREATE INDEX "subscription_charges_subscription_id_status_idx" ON "subscription_charges"("subscription_id", "status");

CREATE TABLE "subscription_quotes" (
    "id" UUID NOT NULL,
    "subscription_id" UUID NOT NULL,
    "from_plan_id" TEXT NOT NULL,
    "to_plan_id" TEXT NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "currency" TEXT NOT NULL,
    "period_start" TIMESTAMPTZ(6) NOT NULL,
    "period_end" TIMESTAMPTZ(6) NOT NULL,
    "remaining_days" INTEGER NOT NULL,
    "status" "SubscriptionQuoteStatus" NOT NULL DEFAULT 'pending',
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "confirmed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "subscription_quotes_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "subscription_quotes_subscription_id_status_idx" ON "subscription_quotes"("subscription_id", "status");

CREATE TABLE "subscription_consents" (
    "id" UUID NOT NULL,
    "subscription_id" UUID NOT NULL,
    "type" "SubscriptionConsentType" NOT NULL,
    "granted_by_user_id" UUID NOT NULL,
    "granted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(6),
    "revoked_by_user_id" UUID,

    CONSTRAINT "subscription_consents_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "subscription_consents_subscription_id_type_revoked_at_idx" ON "subscription_consents"("subscription_id", "type", "revoked_at");

CREATE TABLE "subscription_events" (
    "id" UUID NOT NULL,
    "subscription_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "actor_user_id" UUID,
    "metadata" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "subscription_events_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "subscription_events_subscription_id_created_at_idx" ON "subscription_events"("subscription_id", "created_at");

-- AddForeignKey (manual, no modelada en Prisma)
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_establishment_id_fkey"
  FOREIGN KEY ("establishment_id") REFERENCES "establishments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "subscription_periods" ADD CONSTRAINT "subscription_periods_subscription_id_fkey"
  FOREIGN KEY ("subscription_id") REFERENCES "subscriptions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "subscription_charges" ADD CONSTRAINT "subscription_charges_subscription_id_fkey"
  FOREIGN KEY ("subscription_id") REFERENCES "subscriptions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "subscription_charges" ADD CONSTRAINT "subscription_charges_period_id_fkey"
  FOREIGN KEY ("period_id") REFERENCES "subscription_periods"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "subscription_charges" ADD CONSTRAINT "subscription_charges_quote_id_fkey"
  FOREIGN KEY ("quote_id") REFERENCES "subscription_quotes"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "subscription_quotes" ADD CONSTRAINT "subscription_quotes_subscription_id_fkey"
  FOREIGN KEY ("subscription_id") REFERENCES "subscriptions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "subscription_consents" ADD CONSTRAINT "subscription_consents_subscription_id_fkey"
  FOREIGN KEY ("subscription_id") REFERENCES "subscriptions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "subscription_events" ADD CONSTRAINT "subscription_events_subscription_id_fkey"
  FOREIGN KEY ("subscription_id") REFERENCES "subscriptions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "subscription_consents" ADD CONSTRAINT "subscription_consents_granted_by_user_id_fkey"
  FOREIGN KEY ("granted_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "subscription_consents" ADD CONSTRAINT "subscription_consents_revoked_by_user_id_fkey"
  FOREIGN KEY ("revoked_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "subscription_events" ADD CONSTRAINT "subscription_events_actor_user_id_fkey"
  FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
