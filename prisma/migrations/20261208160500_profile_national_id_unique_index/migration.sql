-- prisma:disable-transaction
CREATE UNIQUE INDEX CONCURRENTLY "profiles_national_id_key" ON "profiles" ("national_id");