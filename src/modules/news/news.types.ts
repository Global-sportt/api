/** Noticia publicada: general (`establishmentId` nulo) o de una sede. */
export interface NewsResponse {
  id: string;
  establishmentId: string | null;
  authorId: string;
  title: string;
  body: string;
  publishedAt: string;
  /** Fin de vigencia; `null` es sin caducidad. */
  endsAt: string | null;
}

/** Página de noticias con cursor opaco. */
export interface NewsPageResponse {
  items: NewsResponse[];
  nextCursor: string | null;
  hasMore: boolean;
}

/**
 * Noticia en el feed público.
 *
 * Sin `authorId`: la ruta es anónima y no revela quién publicó. Solo viaja
 * contenido activo y vigente, así que el cliente no necesita el `status`.
 */
export interface PublicNewsResponse {
  id: string;
  establishmentId: string | null;
  title: string;
  body: string;
  publishedAt: string;
  endsAt: string | null;
}

/** Página del feed público. */
export interface PublicNewsPageResponse {
  items: PublicNewsResponse[];
  nextCursor: string | null;
  hasMore: boolean;
}
