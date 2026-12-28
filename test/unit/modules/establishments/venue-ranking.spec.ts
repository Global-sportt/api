import {
  compareVenueSummaries,
  sortVenueSummaries,
} from '@/modules/establishments/venue-ranking';
import {
  CITY_TIE_VENUE_IDS,
  CITY_TIE_VENUES,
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
} from './mocks/venue-summary-fixtures';

describe('sortVenueSummaries', () => {
  it('ordena de la mejor a la peor calificada y deja las sedes sin reseñas al final', () => {
    expect(venueIds(sortVenueSummaries(RATED_VENUES))).toEqual(RATED_VENUE_IDS);
  });

  it('con `withCity` desempata por ciudad antes que por distancia (catálogo público)', () => {
    const sorted = sortVenueSummaries(CITY_TIE_VENUES, {
      withCity: true,
      withDistance: true,
    });

    expect(venueIds(sorted)).toEqual(CITY_TIE_VENUE_IDS);
  });

  it('sin `withCity` desempata directo por cercanía y deja al final las sedes sin coordenadas', () => {
    const sorted = sortVenueSummaries(DISTANCE_TIE_VENUES, {
      withDistance: true,
    });

    expect(venueIds(sorted)).toEqual(DISTANCE_TIE_VENUE_IDS);
  });

  it('sin punto del cliente no usa la distancia como desempate', () => {
    expect(venueIds(sortVenueSummaries(NAME_TIE_VENUES))).toEqual(
      NAME_TIE_VENUE_IDS,
    );
  });

  it('desempata por nombre y luego por id para que la paginación sea determinista', () => {
    expect(venueIds(sortVenueSummaries(ID_TIE_VENUES))).toEqual(ID_TIE_VENUE_IDS);
  });

  it('no modifica el arreglo recibido', () => {
    const input = [...UNSORTED_VENUES];

    sortVenueSummaries(input);

    expect(venueIds(input)).toEqual(UNSORTED_VENUE_IDS);
  });

  it('acepta el comparador suelto para ordenar en el sitio', () => {
    const venues = [...RATED_VENUES];

    venues.sort((left, right) => compareVenueSummaries(left, right));

    expect(venueIds(venues)).toEqual(RATED_VENUE_IDS);
  });
});
