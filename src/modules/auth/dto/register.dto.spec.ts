import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ProfileSex } from '@prisma/client';
import { RegisterDto } from './register.dto';

const validBody = {
  email: ' Ana@Example.com ',
  password: 'frase-segura-2026',
  firstName: ' Ana ',
  lastName: ' García ',
  nationalId: '10.123.456-7',
  residenceAddress: ' Calle 1 ',
  residenceCity: ' Bogotá ',
  birthDate: '1990-05-20',
  sex: ProfileSex.femenino,
};

describe('RegisterDto', () => {
  it('normaliza correo, texto y cédula', async () => {
    const dto = plainToInstance(RegisterDto, validBody);
    const errors = await validate(dto);

    expect(errors).toEqual([]);
    expect(dto.email).toBe('ana@example.com');
    expect(dto.firstName).toBe('Ana');
    expect(dto.nationalId).toBe('101234567');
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