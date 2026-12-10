export interface EmailBrandOptions {
  webAppUrl: string;
  logoUrl?: string;
  heroImageUrl?: string;
  year?: number;
}

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

const BRAND = {
  name: 'Global Sport',
  tagline: 'Deporte, diversión y bienestar en un solo lugar',
  navy: '#071A3C',
  navyDeep: '#040F26',
  green: '#63C21E',
  greenDark: '#4FA50F',
  ink: '#0B1B3A',
  body: '#2A3A55',
  muted: '#5B6B85',
  link: '#1F5BD8',
  linkBox: '#EAF0FA',
  border: '#E3E8F1',
  page: '#F3F4FA',
};

type HeroIcon = 'lock' | 'mail-check';
type NoteIcon = 'shield-check' | 'info';

interface LayoutInput {
  title: string;
  preheader: string;
  intro: string[];
  ctaLabel: string;
  ctaIcon: 'lock' | 'check';
  url: string;
  expiry: string;
  note: string;
  noteIcon: NoteIcon;
  heroIcon: HeroIcon;
  options: EmailBrandOptions;
}

export function renderVerificationEmail(
  token: string,
  options: EmailBrandOptions,
): RenderedEmail {
  const url = buildUrl(options.webAppUrl, '/verify-email', token);
  const subject = 'Verifica tu correo electrónico';
  const expiry = 'Este enlace estará disponible por 24 horas.';
  const note =
    'Si no creaste una cuenta en Global Sport, puedes ignorar este correo.';
  const intro = [
    'Gracias por registrarte en Global Sport.',
    'Para activar tu cuenta, por favor confirma tu dirección de correo electrónico haciendo clic en el siguiente botón:',
  ];

  return {
    subject,
    text: [
      'Hola,',
      '',
      intro.join('\n\n'),
      '',
      url,
      '',
      expiry,
      '',
      note,
      '',
      `© ${resolveYear(options)} Global Sport. Todos los derechos reservados.`,
    ].join('\n'),
    html: renderLayout({
      title: 'Verifica tu correo electrónico',
      preheader: 'Confirma tu correo para activar tu cuenta en Global Sport.',
      intro,
      ctaLabel: 'Verificar mi correo',
      ctaIcon: 'check',
      url,
      expiry,
      note,
      noteIcon: 'info',
      heroIcon: 'mail-check',
      options,
    }),
  };
}

export function renderPasswordResetEmail(
  token: string,
  options: EmailBrandOptions,
): RenderedEmail {
  const url = buildUrl(options.webAppUrl, '/reset-password', token);
  const subject = 'Recupera tu contraseña';
  const expiry = 'Este enlace estará disponible por 1 hora.';
  const note =
    'Si no solicitaste este cambio, puedes ignorar este correo con total tranquilidad.';
  const intro = [
    'Hemos recibido una solicitud para restablecer la contraseña de tu cuenta en Global Sport.',
    'Haz clic en el siguiente botón para crear una nueva contraseña:',
  ];

  return {
    subject,
    text: [
      'Hola,',
      '',
      intro.join('\n\n'),
      '',
      url,
      '',
      expiry,
      '',
      note,
      '',
      `© ${resolveYear(options)} Global Sport. Todos los derechos reservados.`,
    ].join('\n'),
    html: renderLayout({
      title: 'Recupera tu contraseña',
      preheader: 'Restablece la contraseña de tu cuenta en Global Sport.',
      intro,
      ctaLabel: 'Restablecer mi contraseña',
      ctaIcon: 'lock',
      url,
      expiry,
      note,
      noteIcon: 'shield-check',
      heroIcon: 'lock',
      options,
    }),
  };
}

function renderLayout(input: LayoutInput): string {
  const safeUrl = escapeHtml(input.url);
  const year = resolveYear(input.options);
  const heroBackground = input.options.heroImageUrl
    ? `background-image:url('${escapeHtml(input.options.heroImageUrl)}'),linear-gradient(115deg, rgba(4, 18, 46, 0.96) 0%, rgba(7, 34, 72, 0.86) 55%, rgba(10, 58, 107, 0.55) 100%);background-size:cover,cover;background-position:center,center;background-repeat:no-repeat,no-repeat;`
    : `background-image:radial-gradient(circle at 84% 20%, rgba(140, 200, 255, 0.5) 0%, rgba(140, 200, 255, 0) 38%),radial-gradient(circle at 96% 8%, rgba(255, 255, 255, 0.45) 0%, rgba(255, 255, 255, 0) 14%),linear-gradient(180deg, #0B2B5C 0%, #071F46 58%, #0B3A23 100%);`;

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
        .email-card { width: 100% !important; }
        .hero-cell { padding: 32px 24px !important; }
        .hero-icon { display: none !important; }
        .hero-title { font-size: 26px !important; }
        .body-cell { padding: 28px 24px 8px !important; }
        .footer-cell { padding: 24px 24px !important; }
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
              <td align="center" style="padding:28px 24px 22px;background:#FFFFFF;">
                ${renderLogo(input.options, 'color')}
              </td>
            </tr>
            <tr>
              <td style="background-color:${BRAND.navy};${heroBackground}">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                  <tr>
                    <td class="hero-cell" valign="middle" style="padding:42px 20px 42px 36px;">
                      <div style="width:62px;height:5px;background:${BRAND.green};border-radius:3px;margin:0 0 20px;"></div>
                      <h1 class="hero-title" style="margin:0;font-family:Arial,Helvetica,sans-serif;font-size:32px;line-height:1.2;color:#FFFFFF;font-weight:bold;">${escapeHtml(
                        input.title,
                      )}</h1>
                    </td>
                    <td class="hero-icon" width="150" align="center" valign="middle" style="padding:0 28px 0 0;">
                      ${renderHeroIcon(input.heroIcon)}
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td class="body-cell" style="padding:34px 40px 8px;background:#FFFFFF;font-family:Arial,Helvetica,sans-serif;">
                <p style="margin:0 0 18px;font-size:22px;line-height:1.3;color:${BRAND.ink};font-weight:bold;">Hola,</p>
                ${input.intro
                  .map(
                    (paragraph) =>
                      `<p style="margin:0 0 16px;font-size:16px;line-height:1.65;color:${BRAND.body};">${emphasizeBrand(
                        paragraph,
                      )}</p>`,
                  )
                  .join('\n                ')}
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                  <tr>
                    <td align="center" style="padding:10px 0 6px;">
                      <a href="${safeUrl}" target="_blank" rel="noopener" style="display:inline-block;background-color:${BRAND.greenDark};background-image:linear-gradient(180deg, #6FD62A 0%, ${BRAND.greenDark} 100%);color:#FFFFFF;font-family:Arial,Helvetica,sans-serif;font-size:16px;font-weight:bold;line-height:1.2;text-decoration:none;padding:16px 30px;border-radius:10px;">${renderCtaIcon(
                        input.ctaIcon,
                      )}${escapeHtml(input.ctaLabel)}</a>
                    </td>
                  </tr>
                </table>
                <p style="margin:24px 0 10px;font-size:14px;line-height:1.6;color:#43536E;">Si el botón no funciona, copia y pega el siguiente enlace en tu navegador:</p>
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                  <tr>
                    <td align="center" style="background:${BRAND.linkBox};border-radius:8px;padding:14px 16px;">
                      <a href="${safeUrl}" target="_blank" rel="noopener" style="color:${BRAND.link};font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:1.5;text-decoration:none;word-break:break-all;">${safeUrl}</a>
                    </td>
                  </tr>
                </table>
                <p style="margin:14px 0 0;text-align:center;font-size:13px;line-height:1.5;color:${BRAND.muted};">${escapeHtml(
                  input.expiry,
                )}</p>
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0 0;">
                  <tr>
                    <td style="border-top:1px solid ${BRAND.border};padding-top:22px;">
                      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                        <tr>
                          <td width="46" valign="top" style="padding:1px 12px 0 0;">
                            ${renderNoteIcon(input.noteIcon)}
                          </td>
                          <td valign="top" style="font-size:14px;line-height:1.55;color:#43536E;">${escapeHtml(
                            input.note,
                          )}</td>
                        </tr>
                      </table>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td class="footer-cell" style="background:${BRAND.navyDeep};border-bottom:4px solid ${BRAND.green};padding:26px 32px;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                  <tr>
                    <td valign="middle" style="padding:0 16px 0 0;">
                      ${renderLogo(input.options, 'white')}
                      <p style="margin:10px 0 0;font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:1.5;color:#D7DEEC;">${BRAND.tagline}</p>
                    </td>
                    <td class="footer-social" valign="middle" align="right" style="white-space:nowrap;">
                      ${renderSocialIcon('f', 'Facebook')}
                      ${renderSocialIcon('IG', 'Instagram')}
                      ${renderSocialIcon('&#9654;', 'YouTube')}
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td align="center" style="background:#FFFFFF;padding:18px 24px 22px;">
                <p style="margin:0;font-family:Arial,Helvetica,sans-serif;font-size:11px;line-height:1.5;color:#7A869C;">© ${year} Global Sport. Todos los derechos reservados.</p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

function renderLogo(options: EmailBrandOptions, variant: 'color' | 'white'): string {
  if (options.logoUrl) {
    return `<img src="${escapeHtml(options.logoUrl)}" width="196" alt="${BRAND.name}" style="display:block;border:0;outline:none;text-decoration:none;height:auto;" />`;
  }

  const globalColor = variant === 'white' ? '#FFFFFF' : '#0B2A5B';
  return `<div style="font-family:Arial,Helvetica,sans-serif;line-height:1;white-space:nowrap;">
                      <span style="display:inline-block;width:30px;height:30px;border:3px solid ${globalColor};border-radius:50%;color:${globalColor};font-size:15px;line-height:26px;text-align:center;vertical-align:middle;">◎</span>
                      <span style="font-size:23px;font-weight:bold;font-style:italic;letter-spacing:0.4px;color:${globalColor};vertical-align:middle;">GLOBAL</span>
                      <span style="font-size:23px;font-weight:bold;font-style:italic;letter-spacing:2px;color:${BRAND.green};vertical-align:middle;">SPORT</span>
                    </div>`;
}

function renderHeroIcon(kind: HeroIcon): string {
  const glyph = kind === 'lock' ? '&#128274;&#65038;' : '&#9993;';
  const label =
    kind === 'lock'
      ? 'Contraseña'
      : 'Correo electrónico verificado';

  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 auto;">
                      <tr>
                        <td width="104" height="104" align="center" valign="middle" aria-label="${label}" style="background:#FFFFFF;border-radius:18px;">
                          <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 auto;">
                            <tr>
                              <td align="center" style="font-size:${kind === 'lock' ? '50px' : '48px'};line-height:1;color:${BRAND.ink};">${glyph}</td>
                              ${
                                kind === 'mail-check'
                                  ? `<td width="32" valign="bottom" style="padding:0 0 2px 2px;">
                                <span style="display:inline-block;width:30px;height:30px;background:${BRAND.green};border-radius:50%;color:#FFFFFF;font-family:Arial,Helvetica,sans-serif;font-size:17px;font-weight:bold;line-height:30px;text-align:center;">&#10003;</span>
                              </td>`
                                  : ''
                              }
                            </tr>
                          </table>
                        </td>
                      </tr>
                    </table>`;
}

function renderCtaIcon(icon: 'lock' | 'check'): string {
  const glyph = icon === 'lock' ? '&#128274;&#65038;' : '&#10003;';
  return `<span style="display:inline-block;width:22px;height:22px;margin-right:8px;background:rgba(255,255,255,0.22);border-radius:50%;color:#FFFFFF;font-size:12px;line-height:22px;text-align:center;vertical-align:middle;">${glyph}</span>`;
}

function renderNoteIcon(icon: NoteIcon): string {
  const glyph = icon === 'shield-check' ? '&#10003;' : 'i';
  return `<span style="display:inline-block;width:32px;height:32px;border:2px solid ${BRAND.link};border-radius:50%;color:${BRAND.link};font-family:Arial,Helvetica,sans-serif;font-size:17px;font-weight:bold;line-height:28px;text-align:center;">${glyph}</span>`;
}

function renderSocialIcon(glyph: string, label: string): string {
  return `<span role="img" aria-label="${label}" style="display:inline-block;width:30px;height:30px;margin-left:8px;background:#FFFFFF;border-radius:50%;color:${BRAND.navyDeep};font-family:Arial,Helvetica,sans-serif;font-size:12px;font-weight:bold;line-height:30px;text-align:center;">${glyph}</span>`;
}

function buildUrl(webAppUrl: string, path: string, token: string): string {
  const url = new URL(path, webAppUrl);
  url.searchParams.set('token', token);
  return url.toString();
}

function emphasizeBrand(text: string): string {
  return escapeHtml(text).replaceAll(
    BRAND.name,
    `<strong style="color:${BRAND.ink}">${BRAND.name}</strong>`,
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
