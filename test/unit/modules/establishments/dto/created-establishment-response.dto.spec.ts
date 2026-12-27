import {
  CreatedEstablishmentDefaultSpaceDto,
  CreatedEstablishmentResponseDto,
} from '@/modules/establishments/dto/created-establishment-response.dto';

describe('CreatedEstablishmentResponseDto', () => {
  it('acepta defaultSpace y owner en la respuesta de alta', () => {
    const defaultSpace = new CreatedEstablishmentDefaultSpaceDto();
    defaultSpace.id = 'space-1';
    defaultSpace.name = 'Cancha principal';
    defaultSpace.slug = 'principal';
    defaultSpace.sport = 'futbol';
    defaultSpace.presentationImageUrl = '/static/space-covers/futbol.jpg';

    const response = new CreatedEstablishmentResponseDto();
    response.defaultSpace = defaultSpace;
    response.owner = {
      membershipId: 'm-1',
      userId: 'u-1',
      status: 'active',
      groups: ['owner'],
    };

    expect(response.defaultSpace.presentationImageUrl).toContain('futbol');
    expect(response.owner.groups).toEqual(['owner']);
  });
});