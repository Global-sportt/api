import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  MAX_RADIUS_KM,
  NEARBY_RADIUS_KM,
  ListMyVenuesQueryDto,
} from '@/modules/venue-recommendations/dto/list-my-venues-query.dto';
import {
  INVALID_QUERIES,
  PARSED_VALID_QUERY,
  RADIUS_DEFAULT_KM,
  RADIUS_MAX_KM,
  RAW_VALID_QUERY,
  VALID_EDGE_QUERIES,
} from '../mocks/venue-recommendation-fixtures';

function toDto(raw: Record<string, unknown>): ListMyVenuesQueryDto {
  return plainToInstance(ListMyVenuesQueryDto, raw);
}

async function errorsFor(raw: Record<string, unknown>): Promise<string[]> {
  const errors = await validate(toDto(raw));
  return errors.map((error) => error.property).sort();
}

describe('ListMyVenuesQueryDto', () => {
  it('acepta la consulta vacía: sin ubicación manda la ciudad del perfil', async () => {
    expect(await errorsFor({})).toEqual([]);
  });

  it('convierte los parámetros de la URL a número', () => {
    expect(toDto(RAW_VALID_QUERY)).toEqual(PARSED_VALID_QUERY);
  });

  it('acepta coordenadas, radio y paginación en los bordes del contrato', async () => {
    for (const query of VALID_EDGE_QUERIES) {
      expect(await errorsFor(query)).toEqual([]);
    }
  });

  it.each(INVALID_QUERIES)('rechaza %s', async (_label, raw, property) => {
    expect(await errorsFor(raw)).toEqual([property]);
  });

  it('el radio y la paginación por defecto son los documentados', () => {
    expect(NEARBY_RADIUS_KM).toBe(RADIUS_DEFAULT_KM);
    expect(MAX_RADIUS_KM).toBe(RADIUS_MAX_KM);
  });
});
