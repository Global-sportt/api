/**
 * Reseña pública de una sede.
 *
 * Nunca lleva `authorId` ni el correo de quien la escribió: las rutas de
 * lectura son anónimas y solo publican un nombre presentable.
 */
export interface VenueReview {
  id: string;
  /** Calificación en estrellas: entero de 1 a 5. */
  rating: number;
  /** Comentario opcional; `null` cuando la reseña es solo estrellas. */
  comment: string | null;
  /** Nombre presentable de quien reseñó (nunca el identificador). */
  authorName: string;
  createdAt: string;
  updatedAt: string;
}

/** Página de reseñas de una sede, con el promedio de estrellas vigente. */
export interface VenueReviewPage {
  items: VenueReview[];
  nextCursor: string | null;
  hasMore: boolean;
  /** Promedio con un decimal; `null` cuando la sede aún no tiene reseñas. */
  ratingAverage: number | null;
  ratingCount: number;
}

/**
 * Reseña propia y estado de calificación de la sede.
 *
 * `canReview` responde si la persona ya puede calificar (tiene una reserva
 * completada en la sede); `review` es su reseña actual o `null`.
 */
export interface MyVenueReviewResponse {
  review: VenueReview | null;
  canReview: boolean;
  ratingAverage: number | null;
  ratingCount: number;
}

/** Agregado de estrellas de una sede. */
export interface VenueRating {
  average: number | null;
  count: number;
}
