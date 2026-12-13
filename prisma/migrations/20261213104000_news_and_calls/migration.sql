-- Noticias y convocatorias.
--
-- `news`: una noticia con `establishment_id` nulo es general (la publica el
-- Maestro); con valor, pertenece a esa sede y exige la capacidad
-- `noticias.crear` del plan. La separación es física: el listado general filtra
-- `establishment_id IS NULL` y el de sede filtra por su id.
--
-- `calls`: la convocatoria cuelga de una reserva (`booking_id` único: una
-- reserva tiene a lo sumo una convocatoria). `slots` son los cupos para
-- acompañantes y no cuentan al organizador. La PK compuesta de
-- `call_participants` impide duplicados; el servicio bloquea la fila de `calls`
-- con `FOR UPDATE` antes de contar para no sobrepasar los cupos en concurrencia.
--
-- No se agrega el índice único completo `security_groups_establishment_id_slug_key`:
-- esos dos índices son parciales a propósito (migración authz_foundation) y el
-- `@@unique` del esquema solo documenta el contrato para el cliente.

-- CreateEnum
CREATE TYPE "CallStatus" AS ENUM ('open', 'closed', 'cancelled');

-- CreateTable
CREATE TABLE "news" (
    "id" UUID NOT NULL,
    "establishment_id" UUID,
    "author_id" UUID NOT NULL,
    "title" VARCHAR(160) NOT NULL,
    "body" VARCHAR(5000) NOT NULL,
    "published_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "news_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "calls" (
    "id" UUID NOT NULL,
    "establishment_id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "created_by_user_id" UUID NOT NULL,
    "description" VARCHAR(1000) NOT NULL,
    "slots" INTEGER NOT NULL,
    "status" "CallStatus" NOT NULL DEFAULT 'open',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "calls_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "call_participants" (
    "call_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "joined_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "call_participants_pkey" PRIMARY KEY ("call_id","user_id")
);

-- CreateIndex
CREATE INDEX "news_establishment_id_published_at_idx" ON "news"("establishment_id", "published_at");

-- CreateIndex
CREATE INDEX "news_published_at_idx" ON "news"("published_at");

-- CreateIndex
CREATE UNIQUE INDEX "calls_booking_id_key" ON "calls"("booking_id");

-- CreateIndex
CREATE INDEX "calls_establishment_id_status_created_at_idx" ON "calls"("establishment_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "call_participants_user_id_idx" ON "call_participants"("user_id");

-- AddForeignKey
ALTER TABLE "news" ADD CONSTRAINT "news_establishment_id_fkey" FOREIGN KEY ("establishment_id") REFERENCES "establishments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "news" ADD CONSTRAINT "news_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "calls" ADD CONSTRAINT "calls_establishment_id_fkey" FOREIGN KEY ("establishment_id") REFERENCES "establishments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "calls" ADD CONSTRAINT "calls_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "calls" ADD CONSTRAINT "calls_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "call_participants" ADD CONSTRAINT "call_participants_call_id_fkey" FOREIGN KEY ("call_id") REFERENCES "calls"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "call_participants" ADD CONSTRAINT "call_participants_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Reglas que Prisma no puede expresar y que el servicio también valida: una
-- noticia vacía o una convocatoria sin cupos no deben existir ni por SQL.
ALTER TABLE "news"
  ADD CONSTRAINT "news_title_length_check"
    CHECK (char_length(btrim("title")) BETWEEN 3 AND 160),
  ADD CONSTRAINT "news_body_length_check"
    CHECK (char_length(btrim("body")) BETWEEN 1 AND 5000);

ALTER TABLE "calls"
  ADD CONSTRAINT "calls_description_length_check"
    CHECK (char_length(btrim("description")) BETWEEN 10 AND 1000),
  ADD CONSTRAINT "calls_slots_range_check"
    CHECK ("slots" BETWEEN 1 AND 50);
