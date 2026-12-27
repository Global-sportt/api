/**
 * Datos de prueba compartidos por las suites de eventos.
 *
 * Las suites reutilizan los mismos UUID para entidades distintas
 * (establecimiento, competencia, equipo, grupo...). Por eso cada UUID se
 * exporta con el sufijo de su valor y, aparte, los alias semánticos que no
 * se repiten entre suites. Los specs no deben declarar estos literales.
 */

export const UUID_1111 = '11111111-1111-4111-8111-111111111111';
export const UUID_2222 = '22222222-2222-4222-8222-222222222222';
export const UUID_3333 = '33333333-3333-4333-8333-333333333333';
export const UUID_4444 = '44444444-4444-4444-8444-444444444444';
export const UUID_5555 = '55555555-5555-4555-8555-555555555555';
export const UUID_6666 = '66666666-6666-4666-8666-666666666666';
export const UUID_7777 = '77777777-7777-4777-8777-777777777777';
export const UUID_8888 = '88888888-8888-4888-8888-888888888888';
export const UUID_9999 = '99999999-9999-4999-8999-999999999999';
export const UUID_AAAA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const UUID_BBBB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
export const UUID_CCCC = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

/** Establecimiento del adaptador de capacidades del plan. */
export const PLAN_ESTABLISHMENT_ID = '3d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d';

// Alias semánticos que solo usan un valor dentro del módulo.
export const PAYMENT_ID = UUID_2222;
export const HOME_ID = UUID_4444;
export const AWAY_ID = UUID_5555;
export const REQUEST_ID = UUID_5555;
export const NOTIFICATION_ID = UUID_6666;
export const BLOCK_ID = UUID_6666;
export const STAFF_ID = UUID_7777;
export const BOOKING_ID = UUID_7777;
export const SPACE_ID = UUID_8888;
export const CONFLICT_BOOKING_ID = UUID_9999;
export const TEAM_A_ID = UUID_AAAA;
export const TEAM_B_ID = UUID_BBBB;
export const TEAM_C_ID = UUID_CCCC;

export const SPORT_NAME = 'Fútbol';
export const OTHER_SPORT_NAME = 'Pádel';
export const COMPETITION_NAME = 'Copa 2027';
export const PUBLIC_COMPETITION_NAME = 'Copa de Fútbol 2027';
export const RENAMED_COMPETITION_NAME = 'Copa renombrada';
export const COMPETITION_SHORT_NAME = 'Copa';
export const TEAM_NAME = 'Los Cóndores';
export const TEAM_SAMPLE_NAME = 'Equipo';
export const AWAY_TEAM_NAME = 'Atlético Sur';
export const GROUP_A_NAME = 'Grupo A';
export const GROUP_B_NAME = 'Grupo B';
export const VENUE_NAME = 'Sede Centro';
export const NORTH_VENUE_NAME = 'Sede Norte';
export const SOUTH_VENUE_NAME = 'Sede Sur';
export const COURT_NAME = 'Cancha Norte';
export const COURT_SLUG = 'cancha-norte';
export const VENUE_SLUG = 'sede-centro';
export const NORTH_VENUE_SLUG = 'sede-norte';
export const SOUTH_VENUE_SLUG = 'sede-sur';
export const PLAYER_DISPLAY_NAME = 'Ana';
export const OTHER_DISPLAY_NAME = 'Ana Jugadora';
export const PLAYER_EMAIL = 'ana@example.test';
export const CITY = 'Bogotá';
export const OTHER_CITY = 'Medellín';
export const PLAN_NAME = 'Plan';

export const CURRENCY = 'COP';
export const WEB_APP_URL = 'https://app.test';
export const API_PUBLIC_URL = 'https://api.test/api/v1';
export const CONFIRMATION_URL = 'https://api.test/api/v1/webhooks/davipay/eventos';
export const CHECKOUT_SCRIPT_URL = 'https://checkout.test/script.js';
export const GATEWAY_BASE_URL = 'https://gateway.test';
