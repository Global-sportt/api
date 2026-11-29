-- Preferencia de aviso interno de la sede.
--
-- La columna nace con default false para las sedes existentes: no se hace
-- backfill ni se toca ninguna otra tabla. Activar el aviso al dueño es una
-- decisión explícita por sede (PATCH /establishments/:id).
ALTER TABLE "establishments"
  ADD COLUMN "notify_owner_on_booking" BOOLEAN NOT NULL DEFAULT false;

-- Rollback manual (Prisma no genera migraciones inversas):
-- ALTER TABLE "establishments" DROP COLUMN IF EXISTS "notify_owner_on_booking";
