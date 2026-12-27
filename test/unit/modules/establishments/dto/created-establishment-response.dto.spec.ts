import {
  CreatedEstablishmentDefaultSpaceDto,
  CreatedEstablishmentResponseDto,
} from '@/modules/establishments/dto/created-establishment-response.dto';
import { MAIN_COURT_NAME, MAIN_SLUG, OWNER_SLUG, SOCCER_SLUG } from '../mocks/establishment-fixtures';


describe('CreatedEstablishmentResponseDto', () => {
  it('acepta defaultSpace y owner en la respuesta de alta', () => {
    const defaultSpace = new CreatedEstablishmentDefaultSpaceDto();
    defaultSpace.id = 'space-1';
    defaultSpace.name = MAIN_COURT_NAME;
    defaultSpace.slug = MAIN_SLUG;
    defaultSpace.sport = SOCCER_SLUG;
    defaultSpace.presentationImageUrl = '/static/space-covers/futbol.jpg';

    const response = new CreatedEstablishmentResponseDto();
    response.defaultSpace = defaultSpace;
    response.owner = {
      membershipId: 'm-1',
      userId: 'u-1',
      status: 'active',
      groups: [OWNER_SLUG],
    };

    expect(response.defaultSpace.presentationImageUrl).toContain(SOCCER_SLUG);
    expect(response.owner.groups).toEqual([OWNER_SLUG]);
  });
});