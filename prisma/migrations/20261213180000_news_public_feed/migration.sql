-- Estado y vigencia de las noticias para el feed público.
--
-- `status` nace `active` para todas las filas existentes: las noticias ya
-- publicadas siguen viéndose. `ends_at` nulo significa "sin caducidad", así que
-- tampoco caduca nada retroactivamente.
--
-- `news_status_published_at_idx` sirve el filtro del feed público
-- (`status = 'active'` ordenado por `published_at`), que es la consulta anónima
-- más caliente de la tabla.
--
-- El CHECK impide una vigencia que termine antes de publicarse: el servicio ya
-- lo valida, pero una fila no debe poder quedar así ni por SQL.

-- CreateEnum
CREATE TYPE "NewsStatus" AS ENUM ('active', 'inactive');

-- AlterTable
ALTER TABLE "news"
  ADD COLUMN "status" "NewsStatus" NOT NULL DEFAULT 'active',
  ADD COLUMN "ends_at" TIMESTAMPTZ(6);

-- CreateIndex
CREATE INDEX "news_status_published_at_idx" ON "news"("status", "published_at");

-- AddCheckConstraint
ALTER TABLE "news"
  ADD CONSTRAINT "news_ends_at_after_published_at_check"
    CHECK ("ends_at" IS NULL OR "ends_at" > "published_at");
