import { EstablishmentStatus } from '@prisma/client';
import { VENUE_REVIEW_MAX_COMMENT } from '@/modules/reviews/dto/save-venue-review.dto';
import { encodeVenueReviewListCursor } from '@/modules/reviews/venue-review-list-cursor';
import {
  ANONYMOUS_REVIEWER_NAME,
  type ReviewerProfile,
} from '@/modules/reviews/venue-review-author';

/**
 * Datos de prueba compartidos por las suites de reseñas.
 *
 * Ids, fechas, perfiles, comentarios y los dobles de Prisma viven aquí; los
 * specs no declaran esos literales.
 */

export const ESTABLISHMENT_ID = '11111111-1111-4111-8111-111111111111';
export const AUTHOR_ID = 'user-1';
export const REVIEW_ID = '22222222-2222-4222-8222-222222222222';
export const BOOKING_ID = 'booking-1';

export const CREATED_AT = new Date('2026-12-20T14:00:00.000Z');
export const UPDATED_AT = new Date('2026-12-27T10:00:00.000Z');

/** Sede que devuelve el doble de Prisma cuando existe y está activa. */
export const ACTIVE_ESTABLISHMENT = {
  id: ESTABLISHMENT_ID,
  status: EstablishmentStatus.active,
};
/** Reserva completada que habilita a calificar. */
export const COMPLETED_BOOKING = { id: BOOKING_ID };
export const COMPLETED_BOOKING_STATUS = 'completed';

/** Escala de estrellas del contrato. */
export const MIN_STARS = 1;
export const MAX_STARS = 5;
/** Estrellas que el servicio debe rechazar: fuera de escala o fraccionarias. */
export const INVALID_RATINGS = [MIN_STARS - 1, MAX_STARS + 1, 4.5];

/** Perfil de quien reseña: nombre de pila y apellido. */
export const REVIEWER_PROFILE: ReviewerProfile = {
  displayName: 'Ana Restrepo',
  firstName: 'Ana',
  lastName: 'Restrepo',
};
/** Nombre que se publica de `REVIEWER_PROFILE`. */
export const REVIEWER_PUBLIC_NAME = 'Ana R.';
/** Perfil con solo nombre de pila. */
export const FIRST_NAME_ONLY_PROFILE: ReviewerProfile = {
  displayName: null,
  firstName: 'Ana',
  lastName: null,
};
/** Perfil de OAuth: el nombre visible trae nombre y apellido juntos. */
export const DISPLAY_NAME_PROFILE: ReviewerProfile = {
  displayName: 'carlos andres gomez',
  firstName: null,
  lastName: null,
};
/** Perfil con un único nombre visible. */
export const SINGLE_DISPLAY_NAME_PROFILE: ReviewerProfile = {
  displayName: 'carlos',
  firstName: null,
  lastName: null,
};
/** Perfil con el nombre visible en blanco: no hay nada que publicar. */
export const BLANK_DISPLAY_NAME_PROFILE: ReviewerProfile = {
  displayName: '   ',
  firstName: null,
  lastName: null,
};
/** Perfiles con el correo usado como nombre de pila: nunca se publica. */
export const EMAIL_AS_FIRST_NAME_PROFILES: ReviewerProfile[] = [
  {
    displayName: null,
    firstName: 'ana@example.test',
    lastName: null,
  },
  {
    displayName: null,
    firstName: 'ana@example.test',
    lastName: 'Restrepo',
  },
];
/** Perfiles con el correo usado como nombre visible: nunca se publica. */
export const EMAIL_AS_DISPLAY_NAME_PROFILES: ReviewerProfile[] = [
  {
    displayName: 'ana@example.test',
    firstName: null,
    lastName: null,
  },
  {
    displayName: 'ana@example.test Restrepo',
    firstName: null,
    lastName: null,
  },
];

/** Tabla de casos publicables: etiqueta, perfil y nombre que se publica. */
export const PUBLIC_NAME_CASES: Array<
  [label: string, profile: ReviewerProfile | null, expected: string]
> = [
  ['nombre de pila y apellido', REVIEWER_PROFILE, REVIEWER_PUBLIC_NAME],
  ['solo nombre de pila', FIRST_NAME_ONLY_PROFILE, 'Ana'],
  ['nombre visible con apellido', DISPLAY_NAME_PROFILE, 'carlos A.'],
  ['nombre visible suelto', SINGLE_DISPLAY_NAME_PROFILE, 'carlos'],
  [
    'nombre visible en blanco',
    BLANK_DISPLAY_NAME_PROFILE,
    ANONYMOUS_REVIEWER_NAME,
  ],
];

/** Reseña guardada por defecto en los dobles de Prisma. */
export const SAVED_RATING = 4;
export const SAVED_COMMENT = 'Muy bien';
/** Comentario con espacios alrededor: el servicio lo recorta. */
export const PADDED_COMMENT = '  Muy bien  ';
/** Comentario en blanco: se guarda como sin comentario. */
export const BLANK_COMMENT = '   ';
/** Promedio y conteo del `groupBy` de reseñas de la sede. */
export const SAVED_AGGREGATE = {
  establishmentId: ESTABLISHMENT_ID,
  _avg: { rating: 4.25 },
  _count: { rating: 4 },
};
/** Promedio que publica la respuesta: el agregado redondeado a una décima. */
export const SAVED_RATING_AVERAGE = 4.3;
export const SAVED_RATING_COUNT = 4;

/** Fila de reseña tal como la devuelve Prisma con `REVIEW_SELECT`. */
export function reviewRow(overrides: Record<string, unknown> = {}) {
  return {
    id: REVIEW_ID,
    rating: SAVED_RATING,
    comment: SAVED_COMMENT,
    createdAt: CREATED_AT,
    updatedAt: UPDATED_AT,
    author: { profile: { ...REVIEWER_PROFILE } },
    ...overrides,
  };
}

/** Reseña publicada que corresponde a `reviewRow()`. */
export const PUBLISHED_REVIEW = {
  id: REVIEW_ID,
  rating: SAVED_RATING,
  comment: SAVED_COMMENT,
  authorName: REVIEWER_PUBLIC_NAME,
  createdAt: CREATED_AT.toISOString(),
  updatedAt: UPDATED_AT.toISOString(),
};

/** Cuerpo de guardado con el comentario tal como lo escribe la persona. */
export const SAVE_REVIEW_INPUT = {
  rating: SAVED_RATING,
  comment: PADDED_COMMENT,
};
/** Cuerpo de guardado con el comentario en blanco. */
export const BLANK_COMMENT_INPUT = {
  rating: MAX_STARS,
  comment: BLANK_COMMENT,
};
/** Cuerpo de guardado sin comentario. */
export const RATING_ONLY_INPUT = { rating: SAVED_RATING };

/** Comentario de un carácter por encima del máximo permitido. */
export const COMMENT_OVER_LIMIT = 'x'.repeat(VENUE_REVIEW_MAX_COMMENT + 1);
/** Comentario de exactamente el máximo de puntos de código, con un emoji final. */
export const COMMENT_AT_LIMIT = `${'a'.repeat(VENUE_REVIEW_MAX_COMMENT - 1)}😀`;
/** Un emoji por encima del máximo de puntos de código. */
export const COMMENT_OVER_LIMIT_EMOJI = '😀'.repeat(
  VENUE_REVIEW_MAX_COMMENT + 1,
);

/** Errores de contrato de la escritura de reseñas. */
export const NOT_ELIGIBLE_ERROR = {
  status: 403,
  code: 'REVIEW_NOT_ELIGIBLE',
};
export const ESTABLISHMENT_NOT_FOUND_ERROR = {
  status: 404,
  code: 'ESTABLISHMENT_NOT_FOUND',
};
export const REVIEW_VALIDATION_ERROR = {
  status: 400,
  code: 'VALIDATION_ERROR',
};

/** Colisión de la clave única (sede, autor) tal como la reporta Prisma. */
export function uniqueConstraintError(): Error {
  return Object.assign(new Error('Unique constraint failed'), {
    code: 'P2002',
  });
}

/** Error de Prisma ajeno a la colisión de la clave: el servicio lo propaga. */
export function recordNotFoundError(): Error {
  return Object.assign(new Error('Fila no encontrada'), { code: 'P2025' });
}

/** Sede inactiva: la lista pública y la reseña propia responden 404. */
export const SUSPENDED_ESTABLISHMENT = {
  id: ESTABLISHMENT_ID,
  status: EstablishmentStatus.suspended,
};
export const PENDING_ESTABLISHMENT = {
  id: ESTABLISHMENT_ID,
  status: EstablishmentStatus.pending,
};

/** Slug público de la sede reseñada. */
export const VENUE_SLUG = 'sede-norte';

/** Reseña destacada: cinco estrellas y un comentario propio. */
export const TOP_RATING = 5;
export const TOP_COMMENT = 'Excelente atención';
export const TOP_REVIEW_ROW = reviewRow({
  rating: TOP_RATING,
  comment: TOP_COMMENT,
});
/** Reseña publicada que corresponde a `TOP_REVIEW_ROW`. */
export const PUBLISHED_TOP_REVIEW = {
  ...PUBLISHED_REVIEW,
  rating: TOP_RATING,
  comment: TOP_COMMENT,
};

/** Ids de las reseñas de la sede, en el orden en que las devuelve Prisma. */
export const ROW_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const ROW_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
export const ROW_C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
export const PAGED_ROWS = [
  reviewRow({ id: ROW_A }),
  reviewRow({ id: ROW_B }),
  reviewRow({ id: ROW_C }),
];
/** Página pedida y filas que la primera página publica. */
export const PAGE_LIMIT = 2;
export const PAGE_TAKE = PAGE_LIMIT + 1;
export const PAGE_ONE_IDS = [ROW_A, ROW_B];
/** Tamaño de página por defecto y el «+1» que pide el servicio para `hasMore`. */
export const DEFAULT_PAGE_LIMIT = 10;
export const DEFAULT_PAGE_TAKE = DEFAULT_PAGE_LIMIT + 1;
/** Cursor de la última reseña publicada en la primera página. */
export const PAGE_CURSOR = encodeVenueReviewListCursor({
  createdAt: CREATED_AT.toISOString(),
  id: ROW_B,
});

/** Ids de sede y agregados de las pruebas del resumen de calificaciones. */
export const FIRST_VENUE_ID = 'e1';
export const SECOND_VENUE_ID = 'e2';
export const RATING_SUMMARY_ROWS = [
  {
    establishmentId: FIRST_VENUE_ID,
    _avg: { rating: 4.25 },
    _count: { rating: 4 },
  },
  { establishmentId: SECOND_VENUE_ID, _avg: { rating: 5 }, _count: { rating: 1 } },
];
/** Agregados publicados que corresponden a `RATING_SUMMARY_ROWS`. */
export const RATING_SUMMARY_EXPECTED = {
  first: { average: 4.3, count: 4 },
  second: { average: 5, count: 1 },
};
/** Fila de sede sin reseñas: promedio nulo y conteo cero. */
export const NO_REVIEWS_AGGREGATE = [
  { establishmentId: FIRST_VENUE_ID, _avg: { rating: null }, _count: { rating: 0 } },
];
/** Agregado suelto de una sede con dos reseñas. */
export const SINGLE_VENUE_AGGREGATE = [
  {
    establishmentId: FIRST_VENUE_ID,
    _avg: { rating: 3.5 },
    _count: { rating: 2 },
  },
];
export const SINGLE_VENUE_RATING = { average: 3.5, count: 2 };

/** Redondeos a una décima: promedio crudo y promedio publicado. */
export const ROUNDING_CASES: Array<[average: number, expected: number]> = [
  [4.25, 4.3],
  [4.24, 4.2],
  [5, 5],
];
/** Promedios ausentes: el resumen los publica como `null`. */
export const ABSENT_AVERAGES = [null, undefined, Number.NaN];

/** Comentarios de ejemplo para el DTO de guardado. */
export const SHORT_COMMENT = 'Regular';
/** Comentario con espacios alrededor y el texto ya recortado que valida el DTO. */
export const SHORT_COMMENT_PADDED = '  bueno  ';
export const SHORT_COMMENT_TRIMMED = 'bueno';
/** Valores de `rating` que el DTO debe rechazar. */
export const INVALID_DTO_RATINGS: unknown[] = [0, 6, 3.5, '5'];
/** Límites de paginación fuera de rango. */
export const INVALID_LIST_LIMITS: unknown[] = [0, 51, 'dos'];
/** Consulta de paginación válida tal como llega por HTTP. */
export const LIST_LIMIT_VALUE = 5;
export const VALID_LIST_QUERY = {
  limit: String(LIST_LIMIT_VALUE),
  cursor: 'abc',
};
