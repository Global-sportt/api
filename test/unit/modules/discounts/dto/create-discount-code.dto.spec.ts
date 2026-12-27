import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  CreateDiscountCodeDto,
} from '@/modules/discounts/dto/create-discount-code.dto';

const validBody = {
  code: 'VERANO10',
  percentage: 10,
  validFrom: '2026-12-01T00:00:00.000Z',
  validUntil: '2027-01-31T23:59:59.000Z',
};

describe('CreateDiscountCodeDto', () => {
  it('recorta los espacios del código antes de validarlo', async () => {
    const dto = plainToInstance(CreateDiscountCodeDto, {
      ...validBody,
      code: '  verano10 ',
    });
    const errors = await validate(dto);

    expect(errors).toEqual([]);
    // El servicio sigue siendo el que pasa a mayúsculas; el DTO solo recorta,
    // para que " VERANO10 " no se rechace con 400 por un espacio de más.
    expect(dto.code).toBe('verano10');
  });

  it('sigue rechazando un código con espacios interiores', async () => {
    const dto = plainToInstance(CreateDiscountCodeDto, {
      ...validBody,
      code: 'VERA NO10',
    });
    const errors = await validate(dto);

    expect(errors.some((error) => error.property === 'code')).toBe(true);
  });
});
