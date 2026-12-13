import { Prisma } from '@prisma/client';

/**
 * Bloqueos de fila que comparten el calendario de partidos y las operaciones
 * que cambian los datos que el calendario valida.
 *
 * Se toman dentro de la transacción (`pg_advisory_xact_lock` y `FOR UPDATE`) y
 * se liberan solos al confirmar o revertir: una transacción que solo envuelva
 * la escritura no cierra la carrera, porque la validación se leyó antes.
 */

/**
 * Candado de la competencia: serializa el alta de bloques con la edición de
 * sedes participantes. Los bloques cuentan dentro de la misma sección crítica
 * en la que se quita la sede, y el alta vuelve a comprobar la participación
 * con el candado tomado.
 */
export async function lockCompetition(
  tx: Prisma.TransactionClient,
  competitionId: string,
): Promise<void> {
  // `$executeRaw`: la función devuelve `void`, que `$queryRaw` no sabe
  // deserializar; el `SELECT` basta para tomar el candado de la transacción.
  //
  // El id llega como texto y PostgreSQL acepta la misma UUID en mayúsculas o
  // minúsculas, pero `hashtext` distingue mayúsculas: `A1B2…` y `a1b2…`
  // tomaban candados distintos y las dos operaciones no se serializaban. El
  // paso por `uuid` normaliza a la forma canónica antes de calcular la clave.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${competitionId}::uuid::text))`;
}

/**
 * Bloquea las inscripciones del partido para que una cancelación concurrente
 * no pueda confirmarse entre la lectura del estado y el `INSERT` del partido.
 */
export async function lockRegistrations(
  tx: Prisma.TransactionClient,
  registrationIds: string[],
): Promise<void> {
  const ids = [...new Set(registrationIds)];
  if (ids.length === 0) return;

  // `ORDER BY id`: dos transacciones que bloquean el mismo conjunto en otro
  // orden se esperarían en cruz (interbloqueo). Mismo criterio que la
  // asignación de grupos, para que todas tomen las filas en el mismo orden.
  await tx.$queryRaw`
    SELECT id FROM registrations
    WHERE id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})
    ORDER BY id
    FOR UPDATE
  `;
}
