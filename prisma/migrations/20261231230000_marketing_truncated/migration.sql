-- Indicador de truncamiento de la audiencia al reclamar la campaña.
--
-- `startSend` puede dejar clientes válidos fuera por el tope
-- `MARKETING_MAX_RECIPIENTS`; se guarda para que `resume` devuelva el mismo
-- resultado que el envío original.

-- AlterTable
ALTER TABLE "marketing_campaigns" ADD COLUMN "truncated" BOOLEAN NOT NULL DEFAULT false;

-- Rollback manual (Prisma no genera migraciones inversas):
-- ALTER TABLE "marketing_campaigns" DROP COLUMN IF EXISTS "truncated";
