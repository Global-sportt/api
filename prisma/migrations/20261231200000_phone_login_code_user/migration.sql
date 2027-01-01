-- El código emitido queda ligado a la cuenta resuelta al pedirlo.
--
-- Así el canje no vuelve a buscar la cuenta por celular: `loginWithCode` carga
-- el usuario guardado y valida su estado antes de abrir la sesión. Las filas
-- anteriores a esta migración quedan con `user_id` nulo y dejan de servir.

-- AlterTable
ALTER TABLE "phone_login_codes" ADD COLUMN "user_id" UUID;

-- CreateIndex
CREATE INDEX "phone_login_codes_user_id_idx" ON "phone_login_codes"("user_id");

-- AddForeignKey
ALTER TABLE "phone_login_codes" ADD CONSTRAINT "phone_login_codes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Rollback manual (Prisma no genera migraciones inversas):
-- ALTER TABLE "phone_login_codes" DROP CONSTRAINT IF EXISTS "phone_login_codes_user_id_fkey";
-- DROP INDEX IF EXISTS "phone_login_codes_user_id_idx";
-- ALTER TABLE "phone_login_codes" DROP COLUMN IF EXISTS "user_id";
