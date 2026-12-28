import { sortRecommendedVenues } from '@/modules/venue-recommendations/venue-recommendation-ranking';
import {
  DISTANCE_TIE_VENUE_IDS,
  DISTANCE_TIE_VENUES,
  ID_TIE_VENUE_IDS,
  ID_TIE_VENUES,
  NAME_TIE_VENUE_IDS,
  NAME_TIE_VENUES,
  RATED_VENUE_IDS,
  RATED_VENUES,
  UNSORTED_VENUE_IDS,
  UNSORTED_VENUES,
  venueIds,
} from '../establishments/mocks/venue-summary-fixtures';

describe('sortRecommendedVenues', () => {
  it('ordena de la mejor a la peor calificada y deja las sedes sin reseñas al final', () => {
    expect(venueIds(sortRecommendedVenues(RATED_VENUES, false))).toEqual(
      RATED_VENUE_IDS,
    );
  });

  it('a igualdad de promedio gana la más cercana y las sedes sin coordenadas van al final', () => {
    expect(venueIds(sortRecommendedVenues(DISTANCE_TIE_VENUES, true))).toEqual(
      DISTANCE_TIE_VENUE_IDS,
    );
  });

  it('sin ubicación del cliente no desempata por distancia', () => {
    expect(venueIds(sortRecommendedVenues(NAME_TIE_VENUES, false))).toEqual(
      NAME_TIE_VENUE_IDS,
    );
  });

  it('desempata por id para que la paginación sea determinista', () => {
    expect(venueIds(sortRecommendedVenues(ID_TIE_VENUES, false))).toEqual(
      ID_TIE_VENUE_IDS,
    );
  });

  it('no modifica el arreglo recibido', () => {
    const input = [...UNSORTED_VENUES];

    sortRecommendedVenues(input, false);

    expect(venueIds(input)).toEqual(UNSORTED_VENUE_IDS);
  });
});
