-- Calificaciones y reseñas de sede. Una sola reseña por jugador y sede:
-- volver a calificar actualiza la fila existente. El promedio publicado se
-- calcula al leer, no se almacena.
CREATE TABLE "establishment_reviews" (
  "id" UUID PRIMARY KEY,
  "establishment_id" UUID NOT NULL REFERENCES "establishments"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "author_id" UUID NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "rating" INTEGER NOT NULL CHECK ("rating" BETWEEN 1 AND 5),
  "comment" VARCHAR(1000),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL
);
CREATE UNIQUE INDEX "establishment_reviews_establishment_id_author_id_key" ON "establishment_reviews"("establishment_id","author_id");
CREATE INDEX "establishment_reviews_establishment_id_created_at_idx" ON "establishment_reviews"("establishment_id","created_at");
