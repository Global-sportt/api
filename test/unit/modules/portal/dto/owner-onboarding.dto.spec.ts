import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { OwnerOnboardingDto } from '@/modules/portal/dto/owner-onboarding.dto';
import { OWNER_DISPLAY_NAME, OWNER_EMAIL_LOWERCASE, OWNER_NATIONAL_ID, VENUE_NAME, VENUE_SLUG } from '../mocks/portal-fixtures';


const user = {
  email: OWNER_EMAIL_LOWERCASE,
  nationalId: OWNER_NATIONAL_ID,
  displayName: OWNER_DISPLAY_NAME,
  password: 'una-frase-larga-y-fácil-de-recordar',
};

const establishment = {
  name: VENUE_NAME,
  slug: VENUE_SLUG,
  transferKey: 'llave-transferencia-2026',
};

describe('OwnerOnboardingDto', () => {
  it('acepta el alta conjunta completa', async () => {
    const dto = plainToInstance(OwnerOnboardingDto, { user, establishment });

    expect(await validate(dto)).toEqual([]);
  });

  it('exige el bloque user en vez de dejar que falle el servicio', async () => {
    const dto = plainToInstance(OwnerOnboardingDto, { establishment });

    const errors = await validate(dto);

    expect(errors.map((error) => error.property)).toContain('user');
    expect(errors[0].constraints).toHaveProperty('isDefined');
  });

  it('exige el bloque establishment en vez de dejar que falle el servicio', async () => {
    const dto = plainToInstance(OwnerOnboardingDto, { user });

    const errors = await validate(dto);

    expect(errors.map((error) => error.property)).toContain('establishment');
    expect(errors[0].constraints).toHaveProperty('isDefined');
  });

  it('rechaza null en user o establishment sin lanzar dentro del validador', async () => {
    for (const body of [
      { user: null, establishment },
      { user, establishment: null },
      { user: null, establishment: null },
    ]) {
      const errors = await validate(plainToInstance(OwnerOnboardingDto, body));

      expect(errors.length).toBeGreaterThan(0);
      for (const error of errors) {
        expect(error.constraints).toHaveProperty('isDefined');
      }
    }
  });
});
