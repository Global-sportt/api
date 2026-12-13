/** Noticia publicada: general (`establishmentId` nulo) o de una sede. */
export interface NewsResponse {
  id: string;
  establishmentId: string | null;
  authorId: string;
  title: string;
  body: string;
  publishedAt: string;
}

/** Página de noticias con cursor opaco. */
export interface NewsPageResponse {
  items: NewsResponse[];
  nextCursor: string | null;
  hasMore: boolean;
}
