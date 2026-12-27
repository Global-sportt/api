import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  CreateEstablishmentDto,
} from '@/modules/establishments/dto/create-establishment.dto';
import { ADDRESS_123, CITY, COURT_NAME, COURT_SLUG, SOCCER_SLUG, SPORT_INPUT, USER_ID, VENUE_CONTACT_EMAIL } from '../mocks/establishment-fixtures';


const validBody = {
  name: COURT_NAME,
  slug: COURT_SLUG,
  address: ADDRESS_123,
  city: CITY,
  contactEmail: VENUE_CONTACT_EMAIL,
  contactPhone: '+57 601',
  sport: SPORT_INPUT,
  transferKey: 'llave-demo',
  ownerUserId: USER_ID,
};

describe('CreateEstablishmentDto', () => {
  it('normaliza el deporte a slug en minúsculas', async () => {
    const dto = plainToInstance(CreateEstablishmentDto, validBody);
    const errors = await validate(dto);

    expect(errors).toEqual([]);
    expect(dto.sport).toBe(SOCCER_SLUG);
  });

  it('rechaza deportes fuera del catálogo', async () => {
    const dto = plainToInstance(CreateEstablishmentDto, {
      ...validBody,
      sport: 'cricket',
    });

    const errors = await validate(dto);
    expect(errors.some((error) => error.property === 'sport')).toBe(true);
  });
});