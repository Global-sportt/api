import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  CreateMyEstablishmentDto,
} from '@/modules/establishments/dto/create-my-establishment.dto';
import { MY_VENUE_BODY } from '../mocks/establishment-service-fixtures';


describe('CreateMyEstablishmentDto', () => {
  it('no exige ownerUserId en onboarding propio', async () => {
    const dto = plainToInstance(CreateMyEstablishmentDto, MY_VENUE_BODY);

    const errors = await validate(dto);
    expect(errors).toEqual([]);
    expect(dto).not.toHaveProperty('ownerUserId');
  });
});