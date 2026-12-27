import type { Prisma } from '@prisma/client';
import type {
  UpdateEstablishmentDto,
} from '@/modules/establishments/dto/update-establishment.dto';
import {
  applyEstablishmentTextProfileUpdates,
} from '@/modules/establishments/establishment-update.helpers';
import { ADDRESS_TEN, OTHER_CITY, PADDED_CITY } from './mocks/establishment-fixtures';


describe('applyEstablishmentTextProfileUpdates', () => {
  const normalize = (value: string | null) =>
    value === null ? null : value.trim() || null;

  it('aplica city y address cuando vienen en el DTO', () => {
    const data: Prisma.EstablishmentUpdateInput = {};
    const changed: string[] = [];
    const dto: UpdateEstablishmentDto = {
      city: PADDED_CITY,
      address: ADDRESS_TEN,
    };

    applyEstablishmentTextProfileUpdates(dto, data, changed, normalize);

    expect(data.city).toBe(OTHER_CITY);
    expect(data.address).toBe(ADDRESS_TEN);
    expect(changed).toEqual(expect.arrayContaining(['city', 'address']));
  });
});