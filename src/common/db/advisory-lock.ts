import type { Prisma } from '@prisma/client';

/** Cliente mínimo para tomar el lock: servicio Prisma o transacción. */
export type AdvisoryLockClient = Pick<Prisma.TransactionClient, '$queryRaw'>;

/**
 * Serializa las operaciones que leen o mueven el estado de un día local de una
 * sede (turnos y cierre diario).
 *
 * El cierre diario no puede leer "cuántos turnos quedan abiertos" y escribir la
 * foto mientras otro request abre, cierra o reabre un turno del mismo día: la
 * foto guardaría un agregado que ya no corresponde al estado real. El lock es
 * de transacción (`pg_advisory_xact_lock`), así se libera solo con el commit o
 * el rollback y no hay que renovarlo ni liberarlo a mano.
 *
 * Se usa `hashtext` porque el lock de dos claves exige enteros y el par
 * (sede, fecha) es estable: una colisión de hash solo agrega serialización
 * entre sedes distintas, nunca permite un solape.
 */
export async function lockEstablishmentDay(
  client: AdvisoryLockClient,
  establishmentId: string,
  localDate: string,
): Promise<void> {
  // `pg_advisory_xact_lock` devuelve `void`, que Prisma no puede deserializar:
  // el cast a texto mantiene la llamada tipada y descartable.
  await client.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${establishmentId.toLowerCase()}), hashtext(${localDate}))::text`;
}
