/**
 * Datos de prueba compartidos por las suites de autenticación.
 *
 * Usuarios, contactos, documentos, URLs de la app y de correo usados por los
 * dobles de prueba. Los specs no deben declarar estos literales.
 */

export const USER_ID = '11111111-1111-4111-8111-111111111111';
export const SESSION_ID = '22222222-2222-4222-8222-222222222222';
export const BOOKING_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

export const USER_EMAIL = 'ana@example.com';
export const USER_EMAIL_PADDED = ' Ana@Example.com ';
export const SHORT_EMAIL = 'a@example.com';
export const CAMILA_EMAIL = 'camila@example.com';
export const MASKED_EMAIL = 'j***@example.com';
export const PLAYER_EMAIL = 'jugador@example.com';
export const MAIL_FROM = 'no-reply@example.com';
export const NEW_USER_EMAIL = 'nuevo@example.com';
export const OWNER_EMAIL = 'owner@example.com';
export const PERSON_EMAIL = 'persona@example.com';

export const FIRST_NAME = 'Ana';
export const PADDED_FIRST_NAME = ' Ana ';
export const LAST_NAME = 'García';
export const PADDED_LAST_NAME = ' García ';
export const SECOND_LAST_NAME = 'Pérez';
export const PADDED_SECOND_LAST_NAME = ' Pérez ';
export const HIDDEN_FIRST_NAME = 'Secreto';
export const HIDDEN_LAST_NAME = 'No listar';
export const DISPLAY_NAME = 'Ana García';
export const OWNER_DISPLAY_NAME = 'Dueño';
export const USER_PASSWORD = ' Cl@ve-ñandú#2026!€ ';
export const ESTABLISHMENT_NAME = 'Sede Norte';

export const RESIDENCE_ADDRESS = 'Calle 1';
export const PADDED_RESIDENCE_ADDRESS = ' Calle 1 ';
export const MAIL_ADDRESS = 'Calle 12 #34-56';
export const MAIL_ADDRESS_LINE = 'Dirección: Calle 12 #34-56';
export const RESIDENCE_CITY = 'Bogotá';
export const PADDED_RESIDENCE_CITY = ' Bogotá ';
export const OTHER_CITY = 'La Unión';
export const NATIONAL_ID = '1234567890';
export const SHORT_NATIONAL_ID = '101234567';

export const LOCAL_API_URL = 'http://localhost:3000';
export const LOCAL_WEB_APP_URL = 'http://localhost:5173';
export const LOCAL_WEB_APP_ROOT_URL = 'http://localhost:5173/';
export const LOCAL_FAQ_URL = 'http://localhost:5173/faq';
export const LOCAL_RESET_URL = 'http://localhost:5173/reset-password?token=tok-2';
export const LOCAL_VERIFY_URL = 'http://localhost:5173/verify-email?token=tok-1';
export const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_REDIRECT_URI = 'http://localhost:3000/api/v1/auth/oauth/google/callback';
export const PRODUCTION_WEB_APP_URL = 'https://app.globalsport.com';
export const PRODUCTION_FAQ_URL = 'https://app.globalsport.com/faq';
export const PRODUCTION_RESET_URL = 'https://app.globalsport.com/reset-password?token=reset-456';
export const PRODUCTION_SECOND_RESET_URL = 'https://app.globalsport.com/reset-password?token=reset-8';
export const PRODUCTION_VERIFY_URL = 'https://app.globalsport.com/verify-email?token=token-123';
export const MAIL_HERO_URL = 'https://cdn.globalsport.com/email/hero.jpg';
export const MAIL_LOGO_URL = 'https://cdn.globalsport.com/email/logo.png';
export const PORTAL_PUBLIC_URL = 'https://globalsport.com';
export const MALICIOUS_URL = 'https://sitio-malicioso.example';
