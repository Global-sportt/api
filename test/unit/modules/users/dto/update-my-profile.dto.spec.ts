import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UpdateMyProfileDto } from '@/modules/users/dto/update-my-profile.dto';

function toDto(body: Record<string, unknown>): UpdateMyProfileDto {
  return plainToInstance(UpdateMyProfileDto, body);
}

describe('UpdateMyProfileDto', () => {
  it('acepta una fecha válida y un body vacío', async () => {
    expect(await validate(toDto({ birthDate: '1995-04-23' }))).toEqual([]);
    expect(await validate(toDto({}))).toEqual([]);
  });

  it('rechaza birthDate null con 400 en vez de dejarlo llegar al servicio', async () => {
    const errors = await validate(toDto({ birthDate: null }));

    const birthDate = errors.find((error) => error.property === 'birthDate');
    expect(birthDate).toBeDefined();
    expect(birthDate?.constraints).toHaveProperty('isString');
  });

  it('rechaza un formato que no es YYYY-MM-DD', async () => {
    const errors = await validate(toDto({ birthDate: '23/04/1995' }));

    const birthDate = errors.find((error) => error.property === 'birthDate');
    expect(birthDate?.constraints).toHaveProperty('matches');
  });

  it('sigue permitiendo borrar la foto con null', async () => {
    expect(await validate(toDto({ avatarUrl: null }))).toEqual([]);
  });
});
