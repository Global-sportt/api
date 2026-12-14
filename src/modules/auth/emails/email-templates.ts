import { portalFaqUrl } from './email-links';

export interface EmailBrandOptions {
  webAppUrl: string;
  /** Base del portal público; si falta se usa `webAppUrl`. */
  portalUrl?: string;
  logoUrl?: string;
  heroImageUrl?: string;
  year?: number;
}

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
  /** Content-ID de las imágenes que el envío debe adjuntar como inline. */
  images: string[];
}

export const EMAIL_IMAGE_CIDS = {
  logo: 'brand-logo',
  logoWhite: 'brand-logo-white',
  social: 'brand-social',
  info: 'icon-info',
  shield: 'icon-shield',
  ctaLock: 'cta-lock',
  ctaCheck: 'cta-check',
  heroVerification: 'hero-verification',
  heroPasswordReset: 'hero-password-reset',
} as const;

const BRAND = {
  navy: '#071A3C',
  navyDeep: '#040F26',
  green: '#63C21E',
  ctaGreen: '#5CBF1E',
  ink: '#0B1B3A',
  body: '#2A3A55',
  muted: '#5B6B85',
  link: '#1F5BD8',
  linkBox: '#EAF0FA',
  border: '#E3E8F1',
  page: '#F3F4FA',
  tagline: 'Deporte, diversión y bienestar en un solo lugar',
};

type CtaIcon = 'lock' | 'check';
type NoteIcon = 'info' | 'shield';

interface EmailSpec {
  path: string;
  subject: string;
  title: string;
  preheader: string;
  intro: string[];
  ctaLabel: string;
  ctaIcon: CtaIcon;
  expiry: string;
  note: string;
  noteIcon: NoteIcon;
  heroCid: string;
}

export function renderVerificationEmail(
  token: string,
  options: EmailBrandOptions,
): RenderedEmail {
  return renderEmail(token, options, {
    path: '/verify-email',
    subject: 'Verifica tu correo electrónico',
    title: 'Verifica tu correo electrónico',
    preheader: 'Confirma tu correo para activar tu cuenta en Global Sport.',
    intro: [
      'Gracias por registrarte en Global Sport.',
      'Para activar tu cuenta, por favor confirma tu dirección de correo electrónico haciendo clic en el siguiente botón:',
    ],
    ctaLabel: 'Verificar mi correo',
    ctaIcon: 'check',
    expiry: 'Este enlace estará disponible por 24 horas.',
    note: 'Si no creaste una cuenta en Global Sport, puedes ignorar este correo.',
    noteIcon: 'info',
    heroCid: EMAIL_IMAGE_CIDS.heroVerification,
  });
}

export function renderPasswordResetEmail(
  token: string,
  options: EmailBrandOptions,
): RenderedEmail {
  return renderEmail(token, options, {
    path: '/reset-password',
    subject: 'Recupera tu contraseña',
    title: 'Recupera tu contraseña',
    preheader: 'Restablece la contraseña de tu cuenta en Global Sport.',
    intro: [
      'Hemos recibido una solicitud para restablecer la contraseña de tu cuenta en Global Sport.',
      'Haz clic en el siguiente botón para crear una nueva contraseña:',
    ],
    ctaLabel: 'Restablecer mi contraseña',
    ctaIcon: 'lock',
    expiry: 'Este enlace estará disponible por 1 hora.',
    note: 'Si no solicitaste este cambio, puedes ignorar este correo con total tranquilidad.',
    noteIcon: 'shield',
    heroCid: EMAIL_IMAGE_CIDS.heroPasswordReset,
  });
}

function renderEmail(
  token: string,
  options: EmailBrandOptions,
  spec: EmailSpec,
): RenderedEmail {
  const url = buildUrl(options.webAppUrl, spec.path, token);
  const faqUrl = portalFaqUrl(options.portalUrl ?? options.webAppUrl);
  const year = resolveYear(options);

  const logoSrc = options.logoUrl ?? cid(EMAIL_IMAGE_CIDS.logo);
  const heroSrc = options.heroImageUrl ?? cid(spec.heroCid);
  const noteIconSrc = cid(
    spec.noteIcon === 'shield' ? EMAIL_IMAGE_CIDS.shield : EMAIL_IMAGE_CIDS.info,
  );
  const ctaIconSrc = cid(
    spec.ctaIcon === 'lock' ? EMAIL_IMAGE_CIDS.ctaLock : EMAIL_IMAGE_CIDS.ctaCheck,
  );

  const images = [
    logoSrc,
    heroSrc,
    cid(EMAIL_IMAGE_CIDS.logoWhite),
    cid(EMAIL_IMAGE_CIDS.social),
    noteIconSrc,
    ctaIconSrc,
  ]
    .filter((src) => src.startsWith('cid:'))
    .map((src) => src.slice('cid:'.length));

  return {
    subject: spec.subject,
    text: [
      'Hola,',
      '',
      spec.intro.join('\n\n'),
      '',
      url,
      '',
      spec.expiry,
      '',
      spec.note,
      '',
      `¿Tienes dudas? Consulta las preguntas frecuentes: ${faqUrl}`,
      '',
      `© ${year} Global Sport. Todos los derechos reservados.`,
    ].join('\n'),
    html: renderLayout({
      title: spec.title,
      preheader: spec.preheader,
      intro: spec.intro,
      ctaLabel: spec.ctaLabel,
      ctaIconSrc,
      logoSrc,
      heroSrc,
      url,
      faqUrl,
      expiry: spec.expiry,
      note: spec.note,
      noteIconSrc,
      year,
    }),
    images,
  };
}

interface LayoutInput {
  title: string;
  preheader: string;
  intro: string[];
  ctaLabel: string;
  ctaIconSrc: string;
  logoSrc: string;
  heroSrc: string;
  url: string;
  faqUrl: string;
  expiry: string;
  note: string;
  noteIconSrc: string;
  year: number;
}

function renderLayout(input: LayoutInput): string {
  const safeUrl = escapeHtml(input.url);
  const safeFaqUrl = escapeHtml(input.faqUrl);
  const paragraphs = input.intro
    .map(
      (paragraph) =>
        `<p style="margin:0 0 16px;font-family:'Inter','Helvetica Neue',Helvetica,Arial,sans-serif;font-size:16px;line-height:1.65;color:${BRAND.body};">${emphasizeBrand(
          paragraph,
        )}</p>`,
    )
    .join('\n                ');

  return `<!doctype html>
<html lang="es">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light only" />
    <meta name="supported-color-schemes" content="light only" />
    <title>${escapeHtml(input.title)}</title>
    <!--[if mso]>
    <style>
      body, table, td, a { font-family: Arial, Helvetica, sans-serif !important; }
    </style>
    <![endif]-->
    <style>
      @media only screen and (max-width: 600px) {
        .email-card { width: 100% !important; border-radius: 0 !important; }
        .body-cell { padding: 28px 24px 8px !important; }
        .footer-cell { padding: 22px 24px !important; }
        .footer-social { padding-top: 16px !important; text-align: left !important; }
      }
    </style>
  </head>
  <body style="margin:0;padding:0;background:${BRAND.page};">
    <div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;">${escapeHtml(input.preheader)}</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${BRAND.page};">
      <tr>
        <td align="center" style="padding:32px 12px;">
          <table role="presentation" class="email-card" width="640" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:640px;background:#FFFFFF;border-radius:18px;overflow:hidden;">
            <tr>
              <td align="center" style="padding:30px 24px 24px;background:#FFFFFF;">
                <img src="${escapeHtml(input.logoSrc)}" width="168" alt="Global Sport" style="display:block;width:168px;max-width:168px;height:auto;border:0;outline:none;text-decoration:none;" />
              </td>
            </tr>
            <tr>
              <td style="padding:0;font-size:0;line-height:0;">
                <img src="${escapeHtml(input.heroSrc)}" width="640" height="260" alt="${escapeHtml(input.title)}" style="display:block;width:100%;max-width:640px;height:auto;border:0;outline:none;text-decoration:none;" />
              </td>
            </tr>
            <tr>
              <td class="body-cell" style="padding:34px 40px 8px;background:#FFFFFF;">
                <p style="margin:0 0 18px;font-family:'Inter','Helvetica Neue',Helvetica,Arial,sans-serif;font-size:22px;line-height:1.3;color:${BRAND.ink};font-weight:bold;">Hola,</p>
                ${paragraphs}
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                  <tr>
                    <td align="center" style="padding:12px 0 6px;">
                      <a href="${safeUrl}" target="_blank" rel="noopener" style="display:inline-block;background:${BRAND.ctaGreen};color:#FFFFFF;font-family:'Inter','Helvetica Neue',Helvetica,Arial,sans-serif;font-size:17px;font-weight:bold;line-height:24px;text-decoration:none;padding:17px 34px;border-radius:999px;"><img src="${escapeHtml(input.ctaIconSrc)}" width="22" height="22" alt="" style="display:inline-block;vertical-align:middle;margin:-2px 9px 0 0;border:0;outline:none;text-decoration:none;" />${escapeHtml(input.ctaLabel)}</a>
                    </td>
                  </tr>
                </table>
                <p style="margin:22px 0 10px;font-family:'Inter','Helvetica Neue',Helvetica,Arial,sans-serif;font-size:14px;line-height:1.6;color:#43536E;">Si el botón no funciona, copia y pega el siguiente enlace en tu navegador:</p>
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                  <tr>
                    <td align="center" style="background:${BRAND.linkBox};border-radius:8px;padding:14px 16px;">
                      <a href="${safeUrl}" target="_blank" rel="noopener" style="color:${BRAND.link};font-family:'Inter','Helvetica Neue',Helvetica,Arial,sans-serif;font-size:13px;line-height:1.5;text-decoration:none;word-break:break-all;">${safeUrl}</a>
                    </td>
                  </tr>
                </table>
                <p style="margin:16px 0 0;text-align:center;font-family:'Inter','Helvetica Neue',Helvetica,Arial,sans-serif;font-size:13px;line-height:1.5;color:${BRAND.muted};">${escapeHtml(
                  input.expiry,
                )}</p>
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0 0;">
                  <tr>
                    <td style="border-top:1px solid ${BRAND.border};padding-top:22px;">
                      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                        <tr>
                          <td width="44" valign="top" style="padding:0 12px 0 0;">
                            <img src="${escapeHtml(input.noteIconSrc)}" width="30" height="30" alt="" style="display:block;border:0;outline:none;text-decoration:none;" />
                          </td>
                          <td valign="top" style="font-family:'Inter','Helvetica Neue',Helvetica,Arial,sans-serif;font-size:14px;line-height:1.55;color:#43536E;">${escapeHtml(
                            input.note,
                          )}</td>
                        </tr>
                      </table>
                    </td>
                  </tr>
                </table>
                <p style="margin:14px 0 0;text-align:center;font-family:'Inter','Helvetica Neue',Helvetica,Arial,sans-serif;font-size:13px;line-height:1.55;color:${BRAND.muted};">¿Tienes dudas? Consulta las <a href="${safeFaqUrl}" target="_blank" rel="noopener" style="color:${BRAND.link};text-decoration:underline;">preguntas frecuentes</a>.</p>
              </td>
            </tr>
            <tr>
              <td class="footer-cell" style="background:${BRAND.navyDeep};border-bottom:4px solid ${BRAND.green};padding:26px 32px;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                  <tr>
                    <td valign="middle" style="padding:0 16px 0 0;">
                      <img src="${cid(EMAIL_IMAGE_CIDS.logoWhite)}" width="150" alt="Global Sport" style="display:block;width:150px;max-width:150px;height:auto;border:0;outline:none;text-decoration:none;" />
                      <p style="margin:10px 0 0;font-family:'Inter','Helvetica Neue',Helvetica,Arial,sans-serif;font-size:13px;line-height:1.5;color:#D7DEEC;">${BRAND.tagline}</p>
                    </td>
                    <td class="footer-social" valign="middle" align="right" style="white-space:nowrap;">
                      <img src="${cid(EMAIL_IMAGE_CIDS.social)}" width="124" height="35" alt="Facebook, Instagram y YouTube" style="display:inline-block;width:124px;max-width:124px;height:auto;border:0;outline:none;text-decoration:none;" />
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td align="center" style="background:#FFFFFF;padding:18px 24px 22px;">
                <p style="margin:0;font-family:'Inter','Helvetica Neue',Helvetica,Arial,sans-serif;font-size:11px;line-height:1.5;color:#7A869C;">© ${input.year} Global Sport. Todos los derechos reservados.</p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

function cid(name: string): string {
  return `cid:${name}`;
}

function buildUrl(webAppUrl: string, path: string, token: string): string {
  const url = new URL(path, webAppUrl);
  url.searchParams.set('token', token);
  return url.toString();
}

function emphasizeBrand(text: string): string {
  return escapeHtml(text).replaceAll(
    'Global Sport',
    `<strong style="color:${BRAND.ink}">Global Sport</strong>`,
  );
}

function resolveYear(options: EmailBrandOptions): number {
  return options.year ?? new Date().getFullYear();
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
