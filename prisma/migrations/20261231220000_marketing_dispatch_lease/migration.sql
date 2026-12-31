-- Concesión exclusiva y recuperable del despacho de una campaña de Marketing.
--
-- Solo el despacho dueño de la concesión vigente envía entregas y cierra la
-- campaña. Si el proceso se interrumpe, la concesión expira y `resume` la toma
-- para continuar únicamente con las entregas pendientes; las que quedaron en
-- `sending` se cierran como fallidas y no se reenvían.

-- AlterTable
ALTER TABLE "marketing_campaigns" ADD COLUMN "dispatch_lease_id" UUID;
ALTER TABLE "marketing_campaigns" ADD COLUMN "dispatch_lease_expires_at" TIMESTAMPTZ(6);

-- Rollback manual (Prisma no genera migraciones inversas):
-- ALTER TABLE "marketing_campaigns" DROP COLUMN IF EXISTS "dispatch_lease_expires_at";
-- ALTER TABLE "marketing_campaigns" DROP COLUMN IF EXISTS "dispatch_lease_id";
