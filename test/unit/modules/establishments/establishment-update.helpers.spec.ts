import type { Prisma } from '@prisma/client';
import type {
  UpdateEstablishmentDto,
} from '@/modules/establishments/dto/update-establishment.dto';
import {
  applyEstablishmentTextProfileUpdates,
} from '@/modules/establishments/establishment-update.helpers';

describe('applyEstablishmentTextProfileUpdates', () => {
  const normalize = (value: string | null) =>
    value === null ? null : value.trim() || null;

  it('aplica city y address cuando vienen en el DTO', () => {
    const data: Prisma.EstablishmentUpdateInput = {};
    const changed: string[] = [];
    const dto: UpdateEstablishmentDto = {
      city: ' Medellín ',
      address: 'Calle 10',
    };

    applyEstablishmentTextProfileUpdates(dto, data, changed, normalize);

    expect(data.city).toBe('Medellín');
    expect(data.address).toBe('Calle 10');
    expect(changed).toEqual(expect.arrayContaining(['city', 'address']));
  });
});