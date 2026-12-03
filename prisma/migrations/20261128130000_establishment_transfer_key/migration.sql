-- Llave de transferencias por establecimiento.
--
-- Se añade nullable y sin backfill: las sedes existentes quedan sin llave y no
-- podrán cobrar por transferencia ni asignar nuevos dueños hasta que el dueño
-- la configure. Las altas nuevas la exigen en la capa de aplicación.
ALTER TABLE "establishments" ADD COLUMN "transfer_key" TEXT;
