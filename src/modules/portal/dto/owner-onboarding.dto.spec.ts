import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { OwnerOnboardingDto } from './owner-onboarding.dto';

const user = {
  email: 'dueno@example.com',
  nationalId: '1012345678',
  displayName: 'Camila Ríos',
  password: 'una-frase-larga-y-fácil-de-recordar',
};

const establishment = {
  name: 'Cancha Norte',
  slug: 'cancha-norte',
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
});
