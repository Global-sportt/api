import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  CreateEstablishmentDto,
} from '@/modules/establishments/dto/create-establishment.dto';

const validBody = {
  name: 'Cancha Norte',
  slug: 'cancha-norte',
  address: 'Calle 123',
  city: 'Bogotá',
  contactEmail: 'contacto@sede.example',
  contactPhone: '+57 601',
  sport: ' FUTBOL ',
  transferKey: 'llave-demo',
  ownerUserId: '11111111-1111-4111-8111-111111111111',
};

describe('CreateEstablishmentDto', () => {
  it('normaliza el deporte a slug en minúsculas', async () => {
    const dto = plainToInstance(CreateEstablishmentDto, validBody);
    const errors = await validate(dto);

    expect(errors).toEqual([]);
    expect(dto.sport).toBe('futbol');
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