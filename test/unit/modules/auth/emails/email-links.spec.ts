import {
  portalBookingPaymentUrl,
  portalFaqUrl,
} from '@/modules/auth/emails/email-links';
import { BOOKING_ID, LOCAL_FAQ_URL, LOCAL_WEB_APP_ROOT_URL, PRODUCTION_FAQ_URL, PRODUCTION_WEB_APP_URL } from '../mocks/auth-fixtures';



describe('enlaces del portal en los correos', () => {
  describe('portalFaqUrl', () => {
    it('apunta a la FAQ pública del portal', () => {
      expect(portalFaqUrl(PRODUCTION_WEB_APP_URL)).toBe(
        PRODUCTION_FAQ_URL,
      );
    });

    it('tolera una barra final en la base configurada', () => {
      expect(portalFaqUrl(LOCAL_WEB_APP_ROOT_URL)).toBe(
        LOCAL_FAQ_URL,
      );
    });
  });

  describe('portalBookingPaymentUrl', () => {
    it('publica el id opaco en la ruta de pago del portal', () => {
      expect(
        portalBookingPaymentUrl(PRODUCTION_WEB_APP_URL, BOOKING_ID),
      ).toBe(`https://app.globalsport.com/pagar/reserva/${BOOKING_ID}`);
    });

    it('no agrega parámetros ni datos de la reserva a la URL', () => {
      const url = new URL(
        portalBookingPaymentUrl(PRODUCTION_WEB_APP_URL, BOOKING_ID)!,
      );

      expect(url.search).toBe('');
      expect(url.hash).toBe('');
      expect(url.pathname).toBe(`/pagar/reserva/${BOOKING_ID}`);
    });

    it('recorta los espacios alrededor del id', () => {
      expect(
        portalBookingPaymentUrl(
          PRODUCTION_WEB_APP_URL,
          ` ${BOOKING_ID} `,
        ),
      ).toBe(`https://app.globalsport.com/pagar/reserva/${BOOKING_ID}`);
    });

    it('devuelve null cuando el id no es un UUID de reserva', () => {
      const invalid = [
        '',
        '   ',
        'no-es-uuid',
        '../../panel/configuracion',
        `${BOOKING_ID}/extra`,
        `${BOOKING_ID}?redirect=https://evil.example`,
        'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeee',
      ];

      for (const id of invalid) {
        expect(
          portalBookingPaymentUrl(PRODUCTION_WEB_APP_URL, id),
        ).toBeNull();
      }

      expect(
        portalBookingPaymentUrl(PRODUCTION_WEB_APP_URL, null),
      ).toBeNull();
      expect(
        portalBookingPaymentUrl(PRODUCTION_WEB_APP_URL, undefined),
      ).toBeNull();
    });
  });
});
