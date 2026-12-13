import { Prisma } from '@prisma/client';

/** Permiso de grupo que habilita administrar los eventos de una sede. */
export const EVENTOS_MANAGE_PERMISSION = 'eventos:manage';

/**
 * Alcance de una competencia para una sede: es suya o es sede participante.
 *
 * Se usa en todas las consultas de administración para que una competencia
 * multisede sea gestionable desde cualquiera de sus sedes sin abrir la puerta a
 * sedes ajenas. El `OR` convive con otros filtros del `where` (AND implícito).
 */
export function competitionScope(
  establishmentId: string,
): Prisma.CompetitionWhereInput {
  return {
    OR: [
      { establishmentId },
      { venues: { some: { establishmentId } } },
    ],
  };
}

/**
 * Alcance de un partido para una sede, derivado de su competencia.
 * `competition` es una relación to-one, así que el filtro va implícito en `is`.
 */
export function matchCompetitionScope(
  establishmentId: string,
): Prisma.MatchWhereInput {
  return {
    competition: {
      is: competitionScope(establishmentId),
    },
  };
}
