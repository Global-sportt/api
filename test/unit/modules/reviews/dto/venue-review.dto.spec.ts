import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ListVenueReviewsQueryDto } from '@/modules/reviews/dto/list-venue-reviews-query.dto';
import { SaveVenueReviewDto } from '@/modules/reviews/dto/save-venue-review.dto';

function save(body: Record<string, unknown>) {
  return plainToInstance(SaveVenueReviewDto, body);
}

describe('SaveVenueReviewDto', () => {
  it('acepta estrellas y comentario opcional', async () => {
    await expect(validate(save({ rating: 5 }))).resolves.toEqual([]);
    await expect(
      validate(save({ rating: 1, comment: 'Regular' })),
    ).resolves.toEqual([]);
  });

  it('rechaza estrellas no enteras o fuera de 1 a 5', async () => {
    for (const rating of [0, 6, 3.5, '5']) {
      const errors = await validate(save({ rating }));
      expect(errors.map((error) => error.property)).toContain('rating');
    }
  });

  it('rechaza un comentario por encima del máximo', async () => {
    const errors = await validate(save({ rating: 4, comment: 'x'.repeat(1001) }));

    expect(errors.map((error) => error.property)).toContain('comment');
  });

  it('recorta espacios del comentario antes de validar', () => {
    const dto = save({ rating: 4, comment: '  bueno  ' });

    expect(dto.comment).toBe('bueno');
  });
});

describe('ListVenueReviewsQueryDto', () => {
  it('acepta limit y cursor opcionales', async () => {
    await expect(validate(plainToInstance(ListVenueReviewsQueryDto, {}))).resolves.toEqual([]);
    await expect(
      validate(plainToInstance(ListVenueReviewsQueryDto, { limit: '5', cursor: 'abc' })),
    ).resolves.toEqual([]);
  });

  it('rechaza un límite fuera de rango', async () => {
    for (const limit of [0, 51, 'dos']) {
      const errors = await validate(
        plainToInstance(ListVenueReviewsQueryDto, { limit }),
      );
      expect(errors.map((error) => error.property)).toContain('limit');
    }
  });
});
