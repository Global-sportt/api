import { AppError } from '@/common/errors/app-error';
import {
  parseCreateEstablishmentDto,
} from '@/modules/establishments/establishment-create.helpers';
import { ADDRESS, CITY, CURRENCY, OWNER_USER_ID, PADDED_VENUE_NAME, SLUG, SOCCER_SLUG, VENUE_EMAIL, VENUE_EMAIL_UPPERCASE, VENUE_NAME } from './mocks/establishment-fixtures';


describe('parseCreateEstablishmentDto', () => {
  it('valida y normaliza los campos obligatorios', () => {
    const parsed = parseCreateEstablishmentDto({
      name: PADDED_VENUE_NAME,
      slug: SLUG,
      ownerUserId: OWNER_USER_ID,
      transferKey: 'llave-demo',
      address: ADDRESS,
      city: CITY,
      contactEmail: VENUE_EMAIL_UPPERCASE,
      contactPhone: '+57 300',
      sport: SOCCER_SLUG,
      currency: 'cop',
    });

    expect(parsed.name).toBe(VENUE_NAME);
    expect(parsed.contactEmail).toBe(VENUE_EMAIL);
    expect(parsed.currency).toBe(CURRENCY);
    expect(parsed.sport).toBe(SOCCER_SLUG);
    expect(parsed.presentationImageUrl).toEqual(expect.any(String));
  });

  it('rechaza deporte inválido', () => {
    expect(() =>
      parseCreateEstablishmentDto({
        name: VENUE_NAME,
        slug: SLUG,
        ownerUserId: OWNER_USER_ID,
        transferKey: 'llave-demo',
        address: ADDRESS,
        city: CITY,
        contactEmail: VENUE_EMAIL,
        contactPhone: '+57 300',
        sport: 'invalido' as 'futbol',
      }),
    ).toThrow(AppError);
  });
});