import {
  ANONYMOUS_REVIEWER_NAME,
  publicReviewerName,
} from '@/modules/reviews/venue-review-author';

describe('publicReviewerName', () => {
  it('usa nombre e inicial del apellido', () => {
    expect(
      publicReviewerName({
        displayName: 'Ana María Restrepo',
        firstName: 'Ana',
        lastName: 'restrepo',
      }),
    ).toBe('Ana R.');
  });

  it('con solo nombre de pila lo publica tal cual', () => {
    expect(
      publicReviewerName({ displayName: null, firstName: 'Ana', lastName: null }),
    ).toBe('Ana');
  });

  it('sin nombre de pila abrevia el nombre visible', () => {
    expect(
      publicReviewerName({
        displayName: 'carlos andres gomez',
        firstName: null,
        lastName: null,
      }),
    ).toBe('carlos A.');
    expect(
      publicReviewerName({ displayName: 'carlos', firstName: null, lastName: null }),
    ).toBe('carlos');
  });

  it('sin perfil publica el nombre genérico', () => {
    expect(publicReviewerName(null)).toBe(ANONYMOUS_REVIEWER_NAME);
    expect(
      publicReviewerName({ displayName: '   ', firstName: null, lastName: null }),
    ).toBe(ANONYMOUS_REVIEWER_NAME);
  });
});
