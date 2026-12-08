-- Datos de identidad del perfil (registro ampliado).

CREATE TYPE "ProfileSex" AS ENUM ('masculino', 'femenino', 'otro', 'no_especifica');

ALTER TABLE "profiles"
  ADD COLUMN "first_name" TEXT,
  ADD COLUMN "last_name" TEXT,
  ADD COLUMN "national_id" TEXT,
  ADD COLUMN "residence_address" TEXT,
  ADD COLUMN "residence_city" TEXT,
  ADD COLUMN "birth_date" DATE,
  ADD COLUMN "sex" "ProfileSex";

CREATE UNIQUE INDEX "profiles_national_id_key" ON "profiles" ("national_id")
  WHERE "national_id" IS NOT NULL;

ALTER TABLE "profiles"
  ADD CONSTRAINT "profiles_first_name_length_check"
  CHECK ("first_name" IS NULL OR char_length("first_name") <= 80);

ALTER TABLE "profiles"
  ADD CONSTRAINT "profiles_last_name_length_check"
  CHECK ("last_name" IS NULL OR char_length("last_name") <= 80);

ALTER TABLE "profiles"
  ADD CONSTRAINT "profiles_national_id_format_check"
  CHECK (
    "national_id" IS NULL
    OR "national_id" ~ '^[0-9]{6,10}$'
  );

ALTER TABLE "profiles"
  ADD CONSTRAINT "profiles_residence_address_length_check"
  CHECK (
    "residence_address" IS NULL
    OR char_length("residence_address") <= 300
  );

ALTER TABLE "profiles"
  ADD CONSTRAINT "profiles_residence_city_length_check"
  CHECK (
    "residence_city" IS NULL
    OR char_length("residence_city") <= 120
  );