-- Coordenadas y estado de geocodificación de las sedes (ADR-001).
--
-- La dirección sigue siendo el dato autoritativo: las coordenadas son un
-- enriquecimiento. `geocoding_query_hash` permite detectar coordenadas
-- obsoletas cuando la dirección o la ciudad cambian.

CREATE TYPE "GeocodingStatus" AS ENUM ('pending', 'ok', 'failed');

ALTER TABLE "establishments"
  ADD COLUMN "latitude" DECIMAL(9,6),
  ADD COLUMN "longitude" DECIMAL(9,6),
  ADD COLUMN "geocoding_status" "GeocodingStatus" NOT NULL DEFAULT 'pending',
  ADD COLUMN "geocoding_query_hash" CHAR(64),
  ADD COLUMN "geocoded_at" TIMESTAMPTZ(6),
  ADD COLUMN "description" TEXT,
  ADD COLUMN "logo_url" TEXT,
  ADD COLUMN "primary_color" TEXT,
  ADD COLUMN "secondary_color" TEXT,
  ADD COLUMN "banner_url" TEXT;

ALTER TABLE "establishments"
  ADD CONSTRAINT "establishments_description_length_check"
  CHECK ("description" IS NULL OR char_length("description") <= 2000) NOT VALID;

ALTER TABLE "establishments"
  ADD CONSTRAINT "establishments_logo_url_length_check"
  CHECK ("logo_url" IS NULL OR char_length("logo_url") <= 500) NOT VALID;

ALTER TABLE "establishments"
  ADD CONSTRAINT "establishments_banner_url_length_check"
  CHECK ("banner_url" IS NULL OR char_length("banner_url") <= 500) NOT VALID;

ALTER TABLE "establishments"
  ADD CONSTRAINT "establishments_brand_color_check"
  CHECK (
    ("primary_color" IS NULL OR "primary_color" ~ '^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$')
    AND ("secondary_color" IS NULL OR "secondary_color" ~ '^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$')
  ) NOT VALID;

ALTER TABLE "establishments"
  ADD CONSTRAINT "establishments_latitude_check"
  CHECK ("latitude" IS NULL OR ("latitude" >= -90 AND "latitude" <= 90)) NOT VALID;

ALTER TABLE "establishments"
  ADD CONSTRAINT "establishments_longitude_check"
  CHECK ("longitude" IS NULL OR ("longitude" >= -180 AND "longitude" <= 180)) NOT VALID;

ALTER TABLE "establishments"
  ADD CONSTRAINT "establishments_coordinates_pair_check"
  CHECK (("latitude" IS NULL) = ("longitude" IS NULL)) NOT VALID;

ALTER TABLE "establishments"
  ADD CONSTRAINT "establishments_geocoding_query_hash_check"
  CHECK ("geocoding_query_hash" IS NULL OR char_length("geocoding_query_hash") = 64) NOT VALID;

ALTER TABLE "establishments" VALIDATE CONSTRAINT "establishments_latitude_check";
ALTER TABLE "establishments" VALIDATE CONSTRAINT "establishments_longitude_check";
ALTER TABLE "establishments" VALIDATE CONSTRAINT "establishments_coordinates_pair_check";
ALTER TABLE "establishments" VALIDATE CONSTRAINT "establishments_geocoding_query_hash_check";
ALTER TABLE "establishments" VALIDATE CONSTRAINT "establishments_description_length_check";
ALTER TABLE "establishments" VALIDATE CONSTRAINT "establishments_logo_url_length_check";
ALTER TABLE "establishments" VALIDATE CONSTRAINT "establishments_banner_url_length_check";
ALTER TABLE "establishments" VALIDATE CONSTRAINT "establishments_brand_color_check";

CREATE INDEX "establishments_status_city_idx" ON "establishments"("status", "city");
CREATE INDEX "establishments_geocoding_status_idx" ON "establishments"("geocoding_status");
