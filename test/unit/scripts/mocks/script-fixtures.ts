/**
 * Datos de prueba compartidos por las suites de scripts operativos.
 *
 * Contenedor, esquema, ciudad y descripciones de restricciones usados por los
 * dobles de prueba. Los specs no deben declarar estos literales.
 */

export const DB_CONTAINER = 'cu-reservas-pg';
export const AUTHZ_SCHEMA = 'cu_authz';

export const CITY = 'Cali';
export const PARTIAL_INDEX_NAME = 'índices parciales de security_groups';
export const BOOKING_TRIGGER_NAME = 'trigger de responsable en bookings';
export const SYSTEM_KEY_TRIGGER_NAME = 'trigger Q8 usa system_key y no slug';
