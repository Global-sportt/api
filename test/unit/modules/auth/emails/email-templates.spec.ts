import {
  renderPasswordResetEmail,
  renderVerificationEmail,
} from '@/modules/auth/emails/email-templates';
import { PORTAL_PUBLIC_URL, PRODUCTION_RESET_URL, PRODUCTION_SECOND_RESET_URL, PRODUCTION_VERIFY_URL, PRODUCTION_WEB_APP_URL } from '../mocks/auth-fixtures';


function htmlToText(html: string): string {
  return html
    .replace(/<\/(p|div|h1|h2|td|tr|table|li)>/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

describe('email templates', () => {
  const baseOptions = {
    webAppUrl: PRODUCTION_WEB_APP_URL,
    year: 2026,
  };

  describe('renderVerificationEmail', () => {
    it('genera la vista de verificación con el enlace del token y la vigencia de 24 horas', () => {
      const email = renderVerificationEmail('token-123', baseOptions);
      const plain = htmlToText(email.html);

      expect(email.subject).toBe('Verifica tu correo electrónico');
      expect(email.text).toContain(
        PRODUCTION_VERIFY_URL,
      );
      expect(email.text).toContain('24 horas');
      expect(email.text).toContain(
        '¿Tienes dudas? Consulta las preguntas frecuentes: https://app.globalsport.com/faq',
      );

      expect(plain).toContain('Verifica tu correo electrónico');
      expect(email.html).toContain(
        'href="https://app.globalsport.com/verify-email?token=token-123"',
      );
      expect(plain).toContain('Verificar mi correo');
      expect(email.html).toContain('alt="Verifica tu correo electrónico"');
      expect(email.html).toContain('src="cid:hero-verification"');
      expect(email.html).toContain('src="cid:brand-logo"');
      expect(email.html).toContain('src="cid:brand-logo-white"');
      expect(email.html).toContain('src="cid:brand-social"');
      expect(email.images).toEqual(
        expect.arrayContaining([
          'brand-logo',
          'hero-verification',
          'brand-logo-white',
          'brand-social',
          'icon-info',
          'cta-check',
        ]),
      );
      expect(plain).toContain('Gracias por registrarte en Global Sport.');
      expect(plain).toContain('Este enlace estará disponible por 24 horas.');
      expect(plain).toContain(
        'Si no creaste una cuenta en Global Sport, puedes ignorar este correo.',
      );
      expect(plain).toContain(
        '© 2026 Global Sport. Todos los derechos reservados.',
      );
    });
  });

  describe('renderPasswordResetEmail', () => {
    it('genera la vista de restablecimiento con el enlace del token y la vigencia de 1 hora', () => {
      const email = renderPasswordResetEmail('reset-456', baseOptions);
      const plain = htmlToText(email.html);

      expect(email.subject).toBe('Recupera tu contraseña');
      expect(email.text).toContain(
        PRODUCTION_RESET_URL,
      );
      expect(email.text).toContain('1 hora');
      expect(email.text).toContain(
        '¿Tienes dudas? Consulta las preguntas frecuentes: https://app.globalsport.com/faq',
      );

      expect(plain).toContain('Recupera tu contraseña');
      expect(email.html).toContain(
        'href="https://app.globalsport.com/reset-password?token=reset-456"',
      );
      expect(plain).toContain(
        'Hemos recibido una solicitud para restablecer la contraseña de tu cuenta en Global Sport.',
      );
      expect(plain).toContain(
        'Haz clic en el siguiente botón para crear una nueva contraseña:',
      );
      expect(plain).toContain('Restablecer mi contraseña');
      expect(email.html).toContain('alt="Recupera tu contraseña"');
      expect(email.html).toContain('src="cid:hero-password-reset"');
      expect(email.images).toEqual(
        expect.arrayContaining([
          'brand-logo',
          'hero-password-reset',
          'brand-logo-white',
          'brand-social',
          'icon-shield',
          'cta-lock',
        ]),
      );
      expect(plain).toContain('Este enlace estará disponible por 1 hora.');
      expect(plain).toContain(
        'Si no solicitaste este cambio, puedes ignorar este correo con total tranquilidad.',
      );
      expect(plain).toContain(
        '© 2026 Global Sport. Todos los derechos reservados.',
      );
    });
  });

  describe('enlace a preguntas frecuentes', () => {
    it('publica la FAQ del portal una sola vez en el texto y en el HTML', () => {
      const email = renderVerificationEmail('token-7', baseOptions);
      const faqHref = 'href="https://app.globalsport.com/faq"';

      expect(email.text.match(/preguntas frecuentes/gi)).toHaveLength(1);
      expect(email.html.match(/href="https:\/\/app\.globalsport\.com\/faq"/g)).toHaveLength(1);
      expect(email.html).toContain(faqHref);
      expect(email.html).toContain('¿Tienes dudas? Consulta las');
    });

    it('usa la base del portal para la FAQ y la de la web app para el token', () => {
      const email = renderPasswordResetEmail('reset-8', {
        webAppUrl: PRODUCTION_WEB_APP_URL,
        portalUrl: PORTAL_PUBLIC_URL,
        year: 2026,
      });

      expect(email.text).toContain(
        '¿Tienes dudas? Consulta las preguntas frecuentes: https://globalsport.com/faq',
      );
      expect(email.html).toContain('href="https://globalsport.com/faq"');
      expect(email.text).toContain(
        PRODUCTION_SECOND_RESET_URL,
      );
    });
  });
});
