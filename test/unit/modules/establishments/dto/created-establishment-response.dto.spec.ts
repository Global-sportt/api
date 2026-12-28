import {
  CreatedEstablishmentDefaultSpaceDto,
  CreatedEstablishmentResponseDto,
} from '@/modules/establishments/dto/created-establishment-response.dto';
import { OWNER_SLUG, SOCCER_SLUG } from '../mocks/establishment-fixtures';
import {
  CREATED_DEFAULT_SPACE,
  CREATED_VENUE,
} from '../mocks/establishment-service-fixtures';


describe('CreatedEstablishmentResponseDto', () => {
  it('acepta defaultSpace y owner en la respuesta de alta', () => {
    const defaultSpace = Object.assign(
      new CreatedEstablishmentDefaultSpaceDto(),
      CREATED_DEFAULT_SPACE,
    );

    const response = new CreatedEstablishmentResponseDto();
    response.defaultSpace = defaultSpace;
    response.owner = { ...CREATED_VENUE.owner };

    expect(response.defaultSpace.presentationImageUrl).toContain(SOCCER_SLUG);
    expect(response.owner.groups).toEqual([OWNER_SLUG]);
  });
});