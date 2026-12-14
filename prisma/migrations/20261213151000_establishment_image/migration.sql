-- Foto principal de la sede (mtum). Nullable: las sedes existentes no cambian.
--
-- La validación de la URL es la misma que la del logo y el banner
-- (`isStoredMediaUrl` + `MEDIA_URL_MAX_LENGTH` en la API): dominio público
-- configurado del almacenamiento o asset empaquetado, 500 caracteres como
-- tope. La restricción repite el tope para que un INSERT directo no pueda
-- saltarse el contrato; se declara NOT VALID y se valida al final.
ALTER TABLE "establishments" ADD COLUMN "image_url" TEXT;

ALTER TABLE "establishments"
  ADD CONSTRAINT "establishments_image_url_length_check"
  CHECK ("image_url" IS NULL OR char_length("image_url") <= 500) NOT VALID;

ALTER TABLE "establishments" VALIDATE CONSTRAINT "establishments_image_url_length_check";
