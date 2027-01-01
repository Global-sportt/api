-- Acceso con código de un solo uso enviado por WhatsApp.
--
-- `phone_login_codes` guarda el hash (argon2) del código, su vigencia de 15
-- minutos, los intentos fallidos y el momento en que se consumió. La clave es
-- el celular (`57` + 10 dígitos) y no el usuario: el endpoint de envío responde
-- igual exista o no la cuenta, así que un número ajeno no deja fila.
--
-- Los eventos nuevos de `AuthEventType` auditan la solicitud, el ingreso y el
-- intento fallido sin registrar el código ni el celular en claro.

-- AlterEnum
ALTER TYPE "AuthEventType" ADD VALUE 'phone_code_requested';
ALTER TYPE "AuthEventType" ADD VALUE 'phone_login_succeeded';
ALTER TYPE "AuthEventType" ADD VALUE 'phone_login_failed';

-- CreateTable
CREATE TABLE "phone_login_codes" (
    "id" UUID NOT NULL,
    "phone" TEXT NOT NULL,
    "code_hash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "consumed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "phone_login_codes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "phone_login_codes_phone_created_at_idx" ON "phone_login_codes"("phone", "created_at");

-- CreateIndex
CREATE INDEX "phone_login_codes_expires_at_idx" ON "phone_login_codes"("expires_at");

-- CheckConstraints
ALTER TABLE "phone_login_codes"
  ADD CONSTRAINT "phone_login_codes_attempts_check"
  CHECK ("attempts" >= 0);

-- Rollback manual (Prisma no genera migraciones inversas):
-- DROP TABLE IF EXISTS "phone_login_codes";
-- Los valores agregados a "AuthEventType" no se eliminan con ALTER TYPE en
-- caliente; si hay que revertir el tipo completo, crear uno nuevo sin los tres
-- valores, migrar la columna y borrar el anterior.
