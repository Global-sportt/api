import { AppError } from '@/common/errors/app-error';
import {
  parseCreateEstablishmentDto,
} from '@/modules/establishments/establishment-create.helpers';
import { CURRENCY, SOCCER_SLUG, VENUE_EMAIL, VENUE_NAME } from './mocks/establishment-fixtures';
import {
  INVALID_SPORT_CREATE_BODY,
  PARSE_CREATE_BODY,
} from './mocks/establishment-service-fixtures';


describe('parseCreateEstablishmentDto', () => {
  it('valida y normaliza los campos obligatorios', () => {
    const parsed = parseCreateEstablishmentDto(PARSE_CREATE_BODY);

    expect(parsed.name).toBe(VENUE_NAME);
    expect(parsed.contactEmail).toBe(VENUE_EMAIL);
    expect(parsed.currency).toBe(CURRENCY);
    expect(parsed.sport).toBe(SOCCER_SLUG);
    expect(parsed.presentationImageUrl).toEqual(expect.any(String));
  });

  it('rechaza deporte inválido', () => {
    expect(() =>
      parseCreateEstablishmentDto(INVALID_SPORT_CREATE_BODY),
    ).toThrow(AppError);
  });
});