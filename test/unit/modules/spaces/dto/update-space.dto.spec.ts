import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { SpaceStatus } from '@prisma/client';
import { UpdateSpaceDto } from '@/modules/spaces/dto/update-space.dto';

describe('UpdateSpaceDto', () => {
  it('permite actualizar imagen de portada y estado', async () => {
    const dto = plainToInstance(UpdateSpaceDto, {
      presentationImageUrl: '/static/space-covers/padel.jpg',
      status: SpaceStatus.maintenance,
    });

    const errors = await validate(dto);
    expect(errors).toEqual([]);
  });

  it('permite borrar la imagen con null', async () => {
    const dto = plainToInstance(UpdateSpaceDto, {
      presentationImageUrl: null,
    });

    const errors = await validate(dto);
    expect(errors).toEqual([]);
    expect(dto.presentationImageUrl).toBeNull();
  });
});