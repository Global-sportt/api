import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ProfileSex } from '@prisma/client';
import { residenceCities } from '@/modules/auth/residence-catalog';
import { RegisterDto } from '@/modules/auth/dto/register.dto';

const validBody = {
  email: ' Ana@Example.com ',
  password: 'frase-segura-2026',
  firstName: ' Ana ',
  lastName: ' García ',
  nationalId: '10.123.456-7',
  residenceAddress: ' Calle 1 ',
  residenceCity: ' Bogotá ',
  residenceCountry: 'CO',
  residenceCityCode: '11001',
  birthDate: '1990-05-20',
  sex: ProfileSex.femenino,
};

describe('RegisterDto', () => {
  it('conserva los códigos DIVIPOLA únicos y de cinco cifras', () => {
    const codes = residenceCities.map(city => city.code);
    expect(new Set(codes).size).toBe(1122);
    expect(codes.every(code => /^\d{5}$/.test(code))).toBe(true);
    expect(codes).toHaveLength(new Set(codes).size);
  });

  it('normaliza correo, texto y cédula', async () => {
    const dto = plainToInstance(RegisterDto, validBody);
    const errors = await validate(dto);

    expect(errors).toEqual([]);
    expect(dto.email).toBe('ana@example.com');
    expect(dto.firstName).toBe('Ana');
    expect(dto.nationalId).toBe('101234567');
  });

  it('preserva la contraseña exactamente, incluidos espacios y caracteres especiales', async () => {
    const password = ' Cl@ve-ñandú#2026!€ ';
    const dto = plainToInstance(RegisterDto, { ...validBody, password });

    expect(await validate(dto)).toEqual([]);
    expect(dto.password).toBe(password);
  });

  it.each([
    ['residenceCountry', 'PE'],
    ['residenceCountry', undefined],
    ['residenceCityCode', '99999'],
    ['residenceCityCode', '05001'],
    ['residenceCityCode', undefined],
    ['residenceCityCode', 11001],
    ['residenceCity', 'Inventada'],
  ])('rechaza una combinación inválida de %s (%s)', async (field, value) => {
    const errors = await validate(plainToInstance(RegisterDto, { ...validBody, [String(field)]: value }));
    expect(errors.map(error => error.property)).toContain(
      field === 'residenceCountry' ? field : 'residenceCityCode',
    );
  });

  it.each(['05400', '52399'])('acepta La Unión con código %s', async code => {
    const dto = plainToInstance(RegisterDto, {
      ...validBody, residenceCity: 'La Unión', residenceCityCode: code,
    });
    expect(await validate(dto)).toEqual([]);
  });

  it('rechaza cédula corta', async () => {
    const dto = plainToInstance(RegisterDto, {
      ...validBody,
      nationalId: '123',
    });

    const errors = await validate(dto);
    expect(errors.some((error) => error.property === 'nationalId')).toBe(true);
  });
});