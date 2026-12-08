-- Ciudad del establecimiento e imagen de presentación de la cancha.

ALTER TABLE "establishments" ADD COLUMN "city" TEXT;

ALTER TABLE "establishments"
  ADD CONSTRAINT "establishments_city_length_check"
  CHECK ("city" IS NULL OR char_length("city") <= 120) NOT VALID;

ALTER TABLE "spaces" ADD COLUMN "presentation_image_url" TEXT;

ALTER TABLE "spaces"
  ADD CONSTRAINT "spaces_presentation_image_url_length_check"
  CHECK (
    "presentation_image_url" IS NULL
    OR char_length("presentation_image_url") <= 500
  ) NOT VALID;

ALTER TABLE "establishments" VALIDATE CONSTRAINT "establishments_city_length_check";
ALTER TABLE "spaces" VALIDATE CONSTRAINT "spaces_presentation_image_url_length_check";