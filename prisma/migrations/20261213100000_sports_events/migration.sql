-- Eventos deportivos: catálogo de deportes, competencias, grupos, equipos,
-- inscripciones, partidos, resultados y pagos de inscripción.
--
-- Migración aditiva generada con `prisma migrate diff` contra una base que ya
-- tenía todo el historial. Se omite a propósito el índice parcial
-- `security_groups_establishment_id_slug_key` que el diff vuelve a emitir: es
-- la deriva aceptada del ADR-016 y crearlo falla en bases que ya tienen el
-- índice parcial.
--
-- Dinero: `registration_fee_minor` y `amount_minor` usan la unidad mínima
-- cobrable de la moneda (COP en pesos enteros), igual que `bookings.total_minor`.

-- CreateEnum
CREATE TYPE "CompetitionModality" AS ENUM ('teams', 'individual');

-- CreateEnum
CREATE TYPE "CompetitionStatus" AS ENUM ('draft', 'published', 'in_progress', 'finished', 'cancelled');

-- CreateEnum
CREATE TYPE "TeamVisibility" AS ENUM ('public', 'private');

-- CreateEnum
CREATE TYPE "TeamMemberRole" AS ENUM ('leader', 'member');

-- CreateEnum
CREATE TYPE "JoinRequestStatus" AS ENUM ('pending', 'approved', 'rejected');

-- CreateEnum
CREATE TYPE "RegistrationStatus" AS ENUM ('pending_payment', 'confirmed', 'rejected', 'cancelled');

-- CreateEnum
CREATE TYPE "MatchStatus" AS ENUM ('scheduled', 'played', 'cancelled');

-- CreateEnum
CREATE TYPE "RegistrationPaymentStatus" AS ENUM ('pending', 'paid', 'declined', 'failed');

-- CreateTable
CREATE TABLE "sports" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "sports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "competitions" (
    "id" UUID NOT NULL,
    "establishment_id" UUID NOT NULL,
    "sport_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "modality" "CompetitionModality" NOT NULL,
    "status" "CompetitionStatus" NOT NULL DEFAULT 'draft',
    "registration_fee_minor" BIGINT NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'COP',
    "tiebreak_criteria" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "match_duration_minutes" INTEGER,
    "phases" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "prize" TEXT,
    "rules" TEXT,
    "registration_closes_at" TIMESTAMPTZ(6),
    "starts_at" TIMESTAMPTZ(6),
    "ends_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "competitions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "competition_groups" (
    "id" UUID NOT NULL,
    "competition_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "phase" TEXT NOT NULL DEFAULT 'grupos',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "competition_groups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "teams" (
    "id" UUID NOT NULL,
    "competition_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "leader_id" UUID NOT NULL,
    "visibility" "TeamVisibility" NOT NULL DEFAULT 'public',
    "group_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "teams_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "team_members" (
    "team_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" "TeamMemberRole" NOT NULL DEFAULT 'member',
    "joined_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "team_members_pkey" PRIMARY KEY ("team_id","user_id")
);

-- CreateTable
CREATE TABLE "team_join_requests" (
    "id" UUID NOT NULL,
    "team_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "status" "JoinRequestStatus" NOT NULL DEFAULT 'pending',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMPTZ(6),
    "resolved_by_user_id" UUID,

    CONSTRAINT "team_join_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "registrations" (
    "id" UUID NOT NULL,
    "competition_id" UUID NOT NULL,
    "team_id" UUID,
    "user_id" UUID,
    "status" "RegistrationStatus" NOT NULL DEFAULT 'pending_payment',
    "payment_method" "PaymentMethod",
    "amount_minor" BIGINT NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'COP',
    "paid_at" TIMESTAMPTZ(6),
    "group_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "registrations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "matches" (
    "id" UUID NOT NULL,
    "competition_id" UUID NOT NULL,
    "group_id" UUID,
    "home_registration_id" UUID NOT NULL,
    "away_registration_id" UUID NOT NULL,
    "status" "MatchStatus" NOT NULL DEFAULT 'scheduled',
    "scheduled_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "matches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "match_results" (
    "id" UUID NOT NULL,
    "match_id" UUID NOT NULL,
    "home_score" INTEGER NOT NULL,
    "away_score" INTEGER NOT NULL,
    "home_sets" INTEGER,
    "away_sets" INTEGER,
    "home_games" INTEGER,
    "away_games" INTEGER,
    "home_yellow_cards" INTEGER NOT NULL DEFAULT 0,
    "home_red_cards" INTEGER NOT NULL DEFAULT 0,
    "away_yellow_cards" INTEGER NOT NULL DEFAULT 0,
    "away_red_cards" INTEGER NOT NULL DEFAULT 0,
    "registered_by_user_id" UUID NOT NULL,
    "registered_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "match_results_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "registration_payments" (
    "id" UUID NOT NULL,
    "registration_id" UUID NOT NULL,
    "reference" TEXT NOT NULL,
    "provider_session_id" TEXT,
    "provider_ref" TEXT,
    "provider_transaction_id" TEXT,
    "status" "RegistrationPaymentStatus" NOT NULL DEFAULT 'pending',
    "amount_minor" BIGINT NOT NULL,
    "currency" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "registration_payments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "sports_code_key" ON "sports"("code");

-- CreateIndex
CREATE INDEX "competitions_establishment_id_status_idx" ON "competitions"("establishment_id", "status");

-- CreateIndex
CREATE INDEX "competitions_sport_id_idx" ON "competitions"("sport_id");

-- CreateIndex
CREATE UNIQUE INDEX "competitions_establishment_id_name_key" ON "competitions"("establishment_id", "name");

-- CreateIndex
CREATE INDEX "competition_groups_competition_id_idx" ON "competition_groups"("competition_id");

-- CreateIndex
CREATE UNIQUE INDEX "competition_groups_competition_id_phase_name_key" ON "competition_groups"("competition_id", "phase", "name");

-- CreateIndex
CREATE INDEX "teams_competition_id_idx" ON "teams"("competition_id");

-- CreateIndex
CREATE INDEX "teams_leader_id_idx" ON "teams"("leader_id");

-- CreateIndex
CREATE INDEX "teams_group_id_idx" ON "teams"("group_id");

-- CreateIndex
CREATE UNIQUE INDEX "teams_competition_id_name_key" ON "teams"("competition_id", "name");

-- CreateIndex
CREATE INDEX "team_members_user_id_idx" ON "team_members"("user_id");

-- CreateIndex
CREATE INDEX "team_join_requests_user_id_status_idx" ON "team_join_requests"("user_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "team_join_requests_team_id_user_id_key" ON "team_join_requests"("team_id", "user_id");

-- CreateIndex
CREATE INDEX "registrations_competition_id_status_idx" ON "registrations"("competition_id", "status");

-- CreateIndex
CREATE INDEX "registrations_team_id_idx" ON "registrations"("team_id");

-- CreateIndex
CREATE INDEX "registrations_user_id_idx" ON "registrations"("user_id");

-- CreateIndex
CREATE INDEX "registrations_group_id_idx" ON "registrations"("group_id");

-- CreateIndex
CREATE UNIQUE INDEX "registrations_competition_id_team_id_key" ON "registrations"("competition_id", "team_id");

-- CreateIndex
CREATE UNIQUE INDEX "registrations_competition_id_user_id_key" ON "registrations"("competition_id", "user_id");

-- CreateIndex
CREATE INDEX "matches_competition_id_scheduled_at_idx" ON "matches"("competition_id", "scheduled_at");

-- CreateIndex
CREATE INDEX "matches_group_id_idx" ON "matches"("group_id");

-- CreateIndex
CREATE UNIQUE INDEX "match_results_match_id_key" ON "match_results"("match_id");

-- CreateIndex
CREATE UNIQUE INDEX "registration_payments_reference_key" ON "registration_payments"("reference");

-- CreateIndex
CREATE UNIQUE INDEX "registration_payments_provider_ref_key" ON "registration_payments"("provider_ref");

-- CreateIndex
CREATE UNIQUE INDEX "registration_payments_provider_transaction_id_key" ON "registration_payments"("provider_transaction_id");

-- CreateIndex
CREATE INDEX "registration_payments_registration_id_idx" ON "registration_payments"("registration_id");

-- AddForeignKey
ALTER TABLE "competitions" ADD CONSTRAINT "competitions_establishment_id_fkey" FOREIGN KEY ("establishment_id") REFERENCES "establishments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "competitions" ADD CONSTRAINT "competitions_sport_id_fkey" FOREIGN KEY ("sport_id") REFERENCES "sports"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "competition_groups" ADD CONSTRAINT "competition_groups_competition_id_fkey" FOREIGN KEY ("competition_id") REFERENCES "competitions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "teams" ADD CONSTRAINT "teams_competition_id_fkey" FOREIGN KEY ("competition_id") REFERENCES "competitions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "teams" ADD CONSTRAINT "teams_leader_id_fkey" FOREIGN KEY ("leader_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "teams" ADD CONSTRAINT "teams_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "competition_groups"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "team_members" ADD CONSTRAINT "team_members_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "teams"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "team_members" ADD CONSTRAINT "team_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "team_join_requests" ADD CONSTRAINT "team_join_requests_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "teams"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "team_join_requests" ADD CONSTRAINT "team_join_requests_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "registrations" ADD CONSTRAINT "registrations_competition_id_fkey" FOREIGN KEY ("competition_id") REFERENCES "competitions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "registrations" ADD CONSTRAINT "registrations_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "teams"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "registrations" ADD CONSTRAINT "registrations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "registrations" ADD CONSTRAINT "registrations_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "competition_groups"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "matches" ADD CONSTRAINT "matches_competition_id_fkey" FOREIGN KEY ("competition_id") REFERENCES "competitions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "matches" ADD CONSTRAINT "matches_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "competition_groups"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "matches" ADD CONSTRAINT "matches_home_registration_id_fkey" FOREIGN KEY ("home_registration_id") REFERENCES "registrations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "matches" ADD CONSTRAINT "matches_away_registration_id_fkey" FOREIGN KEY ("away_registration_id") REFERENCES "registrations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "match_results" ADD CONSTRAINT "match_results_match_id_fkey" FOREIGN KEY ("match_id") REFERENCES "matches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "match_results" ADD CONSTRAINT "match_results_registered_by_user_id_fkey" FOREIGN KEY ("registered_by_user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "registration_payments" ADD CONSTRAINT "registration_payments_registration_id_fkey" FOREIGN KEY ("registration_id") REFERENCES "registrations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

