import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  CreateEstablishmentDto,
} from '@/modules/establishments/dto/create-establishment.dto';
import { SOCCER_SLUG, UNKNOWN_SPORT } from '../mocks/establishment-fixtures';
import { CREATE_VENUE_BODY } from '../mocks/establishment-service-fixtures';


describe('CreateEstablishmentDto', () => {
  it('normaliza el deporte a slug en minúsculas', async () => {
    const dto = plainToInstance(CreateEstablishmentDto, CREATE_VENUE_BODY);
    const errors = await validate(dto);

    expect(errors).toEqual([]);
    expect(dto.sport).toBe(SOCCER_SLUG);
  });

  it('rechaza deportes fuera del catálogo', async () => {
    const dto = plainToInstance(CreateEstablishmentDto, {
      ...CREATE_VENUE_BODY,
      sport: UNKNOWN_SPORT,
    });

    const errors = await validate(dto);
    expect(errors.some((error) => error.property === 'sport')).toBe(true);
  });
});