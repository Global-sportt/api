import { AppError } from '@/common/errors/app-error';
import type {
  PortalEstablishmentDto,
} from '@/modules/portal/dto/portal-establishment.dto';
import {
  PORTAL_DEFAULT_CURRENCY,
  PORTAL_DEFAULT_SPORT,
  PORTAL_DEFAULT_TIMEZONE,
  parsePortalEstablishment,
} from '@/modules/portal/portal-establishment.helpers';
import { ADDRESS, CITY, CONTACT_EMAIL, CONTACT_EMAIL_UPPERCASE, CONTACT_PHONE, CURRENCY, OWNER_EMAIL, OWNER_EMAIL_LOWERCASE, PADDED_VENUE_NAME, PADDED_VENUE_SLUG, TRANSFER_KEY, VENUE_NAME, VENUE_SLUG } from './mocks/portal-fixtures';



function base(overrides: Partial<PortalEstablishmentDto> = {}): PortalEstablishmentDto {
  return {
    name: PADDED_VENUE_NAME,
    slug: PADDED_VENUE_SLUG,
    transferKey: TRANSFER_KEY,
    ...overrides,
  };
}

describe('parsePortalEstablishment', () => {
  it('aplica los valores por defecto del portal y el correo del actor', () => {
    const parsed = parsePortalEstablishment(base(), OWNER_EMAIL);

    expect(parsed).toMatchObject({
      name: VENUE_NAME,
      slug: VENUE_SLUG,
      transferKey: 'llave-transferencia',
      timezone: PORTAL_DEFAULT_TIMEZONE,
      currency: PORTAL_DEFAULT_CURRENCY,
      sport: PORTAL_DEFAULT_SPORT,
      contactEmail: OWNER_EMAIL_LOWERCASE,
      address: null,
      city: null,
      contactPhone: null,
    });
    expect(parsed.presentationImageUrl).toEqual(expect.any(String));
  });

  it('respeta zona horaria, moneda, contacto y deporte cuando llegan', () => {
    const parsed = parsePortalEstablishment(
      base({
        timezone: 'America/Lima',
        currency: 'pen',
        address: ADDRESS,
        city: CITY,
        contactPhone: CONTACT_PHONE,
        contactEmail: CONTACT_EMAIL_UPPERCASE,
        sport: 'padel',
      }),
      OWNER_EMAIL,
    );

    expect(parsed).toMatchObject({
      timezone: 'America/Lima',
      currency: CURRENCY,
      address: ADDRESS,
      city: CITY,
      contactPhone: CONTACT_PHONE,
      contactEmail: CONTACT_EMAIL,
      sport: 'padel',
    });
  });

  it('rechaza una llave de transferencias ausente o demasiado corta', () => {
    expect(() =>
      parsePortalEstablishment(base({ transferKey: '  ' }), OWNER_EMAIL),
    ).toThrow(AppError);
    expect(() =>
      parsePortalEstablishment(base({ transferKey: 'abc' }), OWNER_EMAIL),
    ).toThrow(AppError);
  });

  it('rechaza slug inválido y zona horaria no IANA', () => {
    expect(() =>
      parsePortalEstablishment(base({ slug: VENUE_NAME }), OWNER_EMAIL),
    ).toThrow(AppError);
    expect(() =>
      parsePortalEstablishment(
        base({ timezone: 'Marte/Cráter' }),
        OWNER_EMAIL,
      ),
    ).toThrow(AppError);
  });

  it('rechaza matrícula de sede vacía y moneda que no sea ISO de 3 letras', () => {
    expect(() =>
      parsePortalEstablishment(base({ name: '   ' }), OWNER_EMAIL),
    ).toThrow(AppError);
    expect(() =>
      parsePortalEstablishment(base({ currency: 'PESOS' }), OWNER_EMAIL),
    ).toThrow(AppError);
  });

  it('normaliza alias de deporte y cae al deporte por defecto', () => {
    expect(parsePortalEstablishment(base({ sport: 'Fútbol' } as never), OWNER_EMAIL).sport)
      .toBe('futbol');

    const parsed = parsePortalEstablishment(base(), OWNER_EMAIL);
    expect(parsed.sport).toBe(PORTAL_DEFAULT_SPORT);
  });
});
