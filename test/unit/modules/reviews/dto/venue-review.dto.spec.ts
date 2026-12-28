import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ListVenueReviewsQueryDto } from '@/modules/reviews/dto/list-venue-reviews-query.dto';
import { SaveVenueReviewDto } from '@/modules/reviews/dto/save-venue-review.dto';
import {
  COMMENT_OVER_LIMIT,
  INVALID_DTO_RATINGS,
  INVALID_LIST_LIMITS,
  MAX_STARS,
  MIN_STARS,
  SHORT_COMMENT,
  SHORT_COMMENT_PADDED,
  SHORT_COMMENT_TRIMMED,
  VALID_LIST_QUERY,
} from '../mocks/venue-review-fixtures';

function save(body: Record<string, unknown>) {
  return plainToInstance(SaveVenueReviewDto, body);
}

describe('SaveVenueReviewDto', () => {
  it('acepta estrellas y comentario opcional', async () => {
    await expect(validate(save({ rating: MAX_STARS }))).resolves.toEqual([]);
    await expect(
      validate(save({ rating: MIN_STARS, comment: SHORT_COMMENT })),
    ).resolves.toEqual([]);
  });

  it('rechaza estrellas no enteras o fuera de 1 a 5', async () => {
    for (const rating of INVALID_DTO_RATINGS) {
      const errors = await validate(save({ rating }));
      expect(errors.map((error) => error.property)).toContain('rating');
    }
  });

  it('rechaza un comentario por encima del máximo', async () => {
    const errors = await validate(
      save({ rating: MAX_STARS, comment: COMMENT_OVER_LIMIT }),
    );

    expect(errors.map((error) => error.property)).toContain('comment');
  });

  it('recorta espacios del comentario antes de validar', () => {
    const dto = save({ rating: MAX_STARS, comment: SHORT_COMMENT_PADDED });

    expect(dto.comment).toBe(SHORT_COMMENT_TRIMMED);
  });
});

describe('ListVenueReviewsQueryDto', () => {
  it('acepta limit y cursor opcionales', async () => {
    await expect(
      validate(plainToInstance(ListVenueReviewsQueryDto, {})),
    ).resolves.toEqual([]);
    await expect(
      validate(plainToInstance(ListVenueReviewsQueryDto, VALID_LIST_QUERY)),
    ).resolves.toEqual([]);
  });

  it('rechaza un límite fuera de rango', async () => {
    for (const limit of INVALID_LIST_LIMITS) {
      const errors = await validate(
        plainToInstance(ListVenueReviewsQueryDto, { limit }),
      );
      expect(errors.map((error) => error.property)).toContain('limit');
    }
  });
});
