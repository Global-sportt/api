-- Audiencia de Marketing: ciudad (DIVIPOLA) y rango de edad.
--
-- Sin ciudad ni edades la campaña se envía a todos los clientes registrados.
-- `audience_city_code` filtra por `profiles.residence_city_code` (con respaldo
-- por nombre cuando el perfil no trae código) y `audience_min_age` /
-- `audience_max_age` acotan la edad calculada con `profiles.birth_date`.

-- AlterTable
ALTER TABLE "marketing_campaigns"
  ADD COLUMN "audience_city_code" VARCHAR(5),
  ADD COLUMN "audience_city_name" TEXT,
  ADD COLUMN "audience_min_age" INTEGER,
  ADD COLUMN "audience_max_age" INTEGER;

-- CheckConstraints
ALTER TABLE "marketing_campaigns"
  ADD CONSTRAINT "marketing_campaigns_audience_city_code_check"
  CHECK ("audience_city_code" IS NULL OR "audience_city_code" ~ '^[0-9]{5}$');

ALTER TABLE "marketing_campaigns"
  ADD CONSTRAINT "marketing_campaigns_audience_city_name_check"
  CHECK ("audience_city_code" IS NULL OR "audience_city_name" IS NOT NULL);

ALTER TABLE "marketing_campaigns"
  ADD CONSTRAINT "marketing_campaigns_audience_min_age_check"
  CHECK ("audience_min_age" IS NULL OR ("audience_min_age" >= 13 AND "audience_min_age" <= 100));

ALTER TABLE "marketing_campaigns"
  ADD CONSTRAINT "marketing_campaigns_audience_max_age_check"
  CHECK ("audience_max_age" IS NULL OR ("audience_max_age" >= 13 AND "audience_max_age" <= 100));

ALTER TABLE "marketing_campaigns"
  ADD CONSTRAINT "marketing_campaigns_audience_age_range_check"
  CHECK (
    "audience_min_age" IS NULL OR
    "audience_max_age" IS NULL OR
    "audience_min_age" <= "audience_max_age"
  );

-- Rollback manual (Prisma no genera migraciones inversas):
-- ALTER TABLE "marketing_campaigns"
--   DROP CONSTRAINT IF EXISTS "marketing_campaigns_audience_age_range_check",
--   DROP CONSTRAINT IF EXISTS "marketing_campaigns_audience_max_age_check",
--   DROP CONSTRAINT IF EXISTS "marketing_campaigns_audience_min_age_check",
--   DROP CONSTRAINT IF EXISTS "marketing_campaigns_audience_city_name_check",
--   DROP CONSTRAINT IF EXISTS "marketing_campaigns_audience_city_code_check",
--   DROP COLUMN IF EXISTS "audience_city_code",
--   DROP COLUMN IF EXISTS "audience_city_name",
--   DROP COLUMN IF EXISTS "audience_min_age",
--   DROP COLUMN IF EXISTS "audience_max_age";
