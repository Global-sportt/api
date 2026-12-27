import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  CreateMyEstablishmentDto,
} from '@/modules/establishments/dto/create-my-establishment.dto';
import { ADDRESS, CITY, SLUG, SOCCER_SLUG, VENUE_EMAIL, VENUE_NAME } from '../mocks/establishment-fixtures';


describe('CreateMyEstablishmentDto', () => {
  it('no exige ownerUserId en onboarding propio', async () => {
    const dto = plainToInstance(CreateMyEstablishmentDto, {
      name: VENUE_NAME,
      slug: SLUG,
      address: ADDRESS,
      city: CITY,
      contactEmail: VENUE_EMAIL,
      contactPhone: '+57 300',
      sport: SOCCER_SLUG,
      transferKey: 'llave-demo',
    });

    const errors = await validate(dto);
    expect(errors).toEqual([]);
    expect(dto).not.toHaveProperty('ownerUserId');
  });
});