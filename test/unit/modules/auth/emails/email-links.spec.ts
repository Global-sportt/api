import {
  portalBookingPaymentUrl,
  portalFaqUrl,
} from '@/modules/auth/emails/email-links';

const BOOKING_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

describe('enlaces del portal en los correos', () => {
  describe('portalFaqUrl', () => {
    it('apunta a la FAQ pública del portal', () => {
      expect(portalFaqUrl('https://app.globalsport.com')).toBe(
        'https://app.globalsport.com/faq',
      );
    });

    it('tolera una barra final en la base configurada', () => {
      expect(portalFaqUrl('http://localhost:5173/')).toBe(
        'http://localhost:5173/faq',
      );
    });
  });

  describe('portalBookingPaymentUrl', () => {
    it('publica el id opaco en la ruta de pago del portal', () => {
      expect(
        portalBookingPaymentUrl('https://app.globalsport.com', BOOKING_ID),
      ).toBe(`https://app.globalsport.com/pagar/reserva/${BOOKING_ID}`);
    });

    it('no agrega parámetros ni datos de la reserva a la URL', () => {
      const url = new URL(
        portalBookingPaymentUrl('https://app.globalsport.com', BOOKING_ID)!,
      );

      expect(url.search).toBe('');
      expect(url.hash).toBe('');
      expect(url.pathname).toBe(`/pagar/reserva/${BOOKING_ID}`);
    });

    it('recorta los espacios alrededor del id', () => {
      expect(
        portalBookingPaymentUrl(
          'https://app.globalsport.com',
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
          portalBookingPaymentUrl('https://app.globalsport.com', id),
        ).toBeNull();
      }

      expect(
        portalBookingPaymentUrl('https://app.globalsport.com', null),
      ).toBeNull();
      expect(
        portalBookingPaymentUrl('https://app.globalsport.com', undefined),
      ).toBeNull();
    });
  });
});
