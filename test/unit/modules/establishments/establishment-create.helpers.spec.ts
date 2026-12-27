import { AppError } from '@/common/errors/app-error';
import {
  parseCreateEstablishmentDto,
} from '@/modules/establishments/establishment-create.helpers';

describe('parseCreateEstablishmentDto', () => {
  it('valida y normaliza los campos obligatorios', () => {
    const parsed = parseCreateEstablishmentDto({
      name: ' Sede ',
      slug: 'sede',
      ownerUserId: '00000000-0000-4000-8000-000000000001',
      transferKey: 'llave-demo',
      address: 'Calle 1',
      city: 'Bogotá',
      contactEmail: 'Sede@EXAMPLE.com',
      contactPhone: '+57 300',
      sport: 'futbol',
      currency: 'cop',
    });

    expect(parsed.name).toBe('Sede');
    expect(parsed.contactEmail).toBe('sede@example.com');
    expect(parsed.currency).toBe('COP');
    expect(parsed.sport).toBe('futbol');
    expect(parsed.presentationImageUrl).toEqual(expect.any(String));
  });

  it('rechaza deporte inválido', () => {
    expect(() =>
      parseCreateEstablishmentDto({
        name: 'Sede',
        slug: 'sede',
        ownerUserId: '00000000-0000-4000-8000-000000000001',
        transferKey: 'llave-demo',
        address: 'Calle 1',
        city: 'Bogotá',
        contactEmail: 'sede@example.com',
        contactPhone: '+57 300',
        sport: 'invalido' as 'futbol',
      }),
    ).toThrow(AppError);
  });
});