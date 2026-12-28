// El guardián de autorización arrastra el adaptador Prisma de Cerbos (ESM); la
// metadata de la ruta y la delegación no lo necesitan.
jest.mock('@cerbos/orm-prisma', () => ({ queryPlanToPrisma: jest.fn() }));

import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { AUTHENTICATED_ONLY_METADATA_KEY } from '@/common/authz/authenticated-only.decorator';
import { AUTHORIZE_METADATA_KEY } from '@/common/authz/authorize.decorator';
import { VenueRecommendationsController } from '@/modules/venue-recommendations/venue-recommendations.controller';
import type { VenueRecommendationsService } from '@/modules/venue-recommendations/venue-recommendations.service';
import {
  MOBILE_SESSION,
  PARSED_VALID_QUERY,
  myVenueFeed,
} from './mocks/venue-recommendation-fixtures';

const SUBJECT = VenueRecommendationsController.prototype as unknown as Record<
  string,
  (...args: unknown[]) => unknown
>;

describe('VenueRecommendationsController', () => {
  it('declara GET me/venues solo con sesión, sin permiso de catálogo', () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, VenueRecommendationsController),
    ).toBe('me/venues');
    expect(Reflect.getMetadata(PATH_METADATA, SUBJECT.list)).toBe('/');
    expect(Reflect.getMetadata(METHOD_METADATA, SUBJECT.list)).toBe(
      RequestMethod.GET,
    );
    expect(
      Reflect.getMetadata(AUTHENTICATED_ONLY_METADATA_KEY, SUBJECT.list),
    ).toBe(true);
    expect(
      Reflect.getMetadata(AUTHORIZE_METADATA_KEY, SUBJECT.list),
    ).toBeUndefined();
  });

  it('delega en el servicio con el usuario de la sesión y la query validada', async () => {
    const response = myVenueFeed();
    const listForUser = jest.fn().mockResolvedValue(response);
    const controller = new VenueRecommendationsController({
      listForUser,
    } as unknown as VenueRecommendationsService);

    await expect(
      controller.list(MOBILE_SESSION, PARSED_VALID_QUERY),
    ).resolves.toBe(response);
    expect(listForUser).toHaveBeenCalledWith(
      MOBILE_SESSION.userId,
      PARSED_VALID_QUERY,
    );
  });
});
