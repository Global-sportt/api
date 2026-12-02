-- Planes y capacidades del establecimiento.
--
-- El plan es del establecimiento, no del usuario: `establishments.plan_id`
-- apunta a un catálogo global (`free`, `basic`, `premium`) y cada beneficio del
-- plan enciende una capacidad estable (`eventos.gestionar`, `noticias.crear`,
-- `convocatorias.lanzar`). El default `free` backfillea las sedes existentes.
--
-- El catálogo y los planes iniciales se insertan aquí, no solo en el seed: una
-- base migrada (CI, staging) necesita la fila `free` antes de que la FK de
-- `establishments.plan_id` se pueda validar, y producción no ejecuta seeds.
--
-- Los triggers reutilizan `bump_authz_version()` (migración
-- 20261127003555_authz_foundation): cambiar un plan, un beneficio o el plan de
-- una sede invalida la caché en memoria de permisos y capacidades.

-- CreateTable
CREATE TABLE "capabilities" (
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "capabilities_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "plans" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "plan_benefits" (
    "id" UUID NOT NULL,
    "plan_id" TEXT NOT NULL,
    "capability_code" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "plan_benefits_pkey" PRIMARY KEY ("id")
);

-- Catálogo de capacidades de la aplicación.
INSERT INTO "capabilities" ("code", "name", "description") VALUES
  ('eventos.gestionar', 'Eventos deportivos', 'Crear competencias, inscripciones y tablas de posiciones del establecimiento.'),
  ('noticias.crear', 'Noticias', 'Publicar noticias del establecimiento.'),
  ('convocatorias.lanzar', 'Convocatorias', 'Lanzar convocatorias a jugadores.');

-- Planes iniciales. Negocio puede cambiarlos con el endpoint del Maestro.
INSERT INTO "plans" ("id", "name", "created_at", "updated_at") VALUES
  ('free', 'Gratuito', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('basic', 'Básico', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('premium', 'Premium', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);

-- Beneficios iniciales: la capa gratuita no enciende nada; básico y premium
-- incluyen eventos.gestionar.
INSERT INTO "plan_benefits" ("id", "plan_id", "capability_code", "label") VALUES
  (gen_random_uuid(), 'basic', 'eventos.gestionar', 'Crear competencias, inscripciones y tablas de posiciones'),
  (gen_random_uuid(), 'basic', 'noticias.crear', 'Publicar noticias del establecimiento'),
  (gen_random_uuid(), 'premium', 'eventos.gestionar', 'Crear competencias, inscripciones y tablas de posiciones'),
  (gen_random_uuid(), 'premium', 'noticias.crear', 'Publicar noticias del establecimiento'),
  (gen_random_uuid(), 'premium', 'convocatorias.lanzar', 'Lanzar convocatorias a jugadores');

-- AlterTable: el default backfillea las sedes existentes con la capa gratuita.
ALTER TABLE "establishments" ADD COLUMN     "plan_id" TEXT NOT NULL DEFAULT 'free';

-- CreateIndex
CREATE UNIQUE INDEX "plans_name_key" ON "plans"("name");

-- CreateIndex
CREATE INDEX "plan_benefits_capability_code_idx" ON "plan_benefits"("capability_code");

-- CreateIndex
CREATE UNIQUE INDEX "plan_benefits_plan_id_capability_code_key" ON "plan_benefits"("plan_id", "capability_code");

-- CreateIndex
CREATE INDEX "establishments_plan_id_idx" ON "establishments"("plan_id");

-- AddForeignKey
ALTER TABLE "establishments" ADD CONSTRAINT "establishments_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "plan_benefits" ADD CONSTRAINT "plan_benefits_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "plan_benefits" ADD CONSTRAINT "plan_benefits_capability_code_fkey" FOREIGN KEY ("capability_code") REFERENCES "capabilities"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- La caché de capacidades comparte la versión global de autorización.
CREATE TRIGGER "trg_plans_authz_version"
AFTER INSERT OR UPDATE OR DELETE ON "plans"
FOR EACH STATEMENT EXECUTE FUNCTION "bump_authz_version"();

CREATE TRIGGER "trg_plan_benefits_authz_version"
AFTER INSERT OR UPDATE OR DELETE ON "plan_benefits"
FOR EACH STATEMENT EXECUTE FUNCTION "bump_authz_version"();

CREATE TRIGGER "trg_establishments_plan_authz_version"
AFTER UPDATE OF "plan_id" ON "establishments"
FOR EACH STATEMENT EXECUTE FUNCTION "bump_authz_version"();
