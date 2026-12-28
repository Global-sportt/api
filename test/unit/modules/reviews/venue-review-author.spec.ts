import {
  ANONYMOUS_REVIEWER_NAME,
  publicReviewerName,
} from '@/modules/reviews/venue-review-author';
import {
  EMAIL_AS_DISPLAY_NAME_PROFILES,
  EMAIL_AS_FIRST_NAME_PROFILES,
  PUBLIC_NAME_CASES,
} from './mocks/venue-review-fixtures';

describe('publicReviewerName', () => {
  it.each(PUBLIC_NAME_CASES)(
    'publica el nombre de %s',
    (_label, profile, expected) => {
      expect(publicReviewerName(profile)).toBe(expected);
    },
  );

  it('sin perfil publica el nombre genérico', () => {
    expect(publicReviewerName(null)).toBe(ANONYMOUS_REVIEWER_NAME);
    expect(publicReviewerName(undefined)).toBe(ANONYMOUS_REVIEWER_NAME);
  });

  it('no publica un correo usado como nombre de pila', () => {
    for (const profile of EMAIL_AS_FIRST_NAME_PROFILES) {
      expect(publicReviewerName(profile)).toBe(ANONYMOUS_REVIEWER_NAME);
    }
  });

  it('no publica un correo usado como nombre visible', () => {
    for (const profile of EMAIL_AS_DISPLAY_NAME_PROFILES) {
      expect(publicReviewerName(profile)).toBe(ANONYMOUS_REVIEWER_NAME);
    }
  });
});
