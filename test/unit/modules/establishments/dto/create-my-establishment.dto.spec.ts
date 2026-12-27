import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  CreateMyEstablishmentDto,
} from '@/modules/establishments/dto/create-my-establishment.dto';

describe('CreateMyEstablishmentDto', () => {
  it('no exige ownerUserId en onboarding propio', async () => {
    const dto = plainToInstance(CreateMyEstablishmentDto, {
      name: 'Sede',
      slug: 'sede',
      address: 'Calle 1',
      city: 'Bogotá',
      contactEmail: 'sede@example.com',
      contactPhone: '+57 300',
      sport: 'futbol',
      transferKey: 'llave-demo',
    });

    const errors = await validate(dto);
    expect(errors).toEqual([]);
    expect(dto).not.toHaveProperty('ownerUserId');
  });
});