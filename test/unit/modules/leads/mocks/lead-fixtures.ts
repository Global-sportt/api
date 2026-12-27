/**
 * Datos de prueba compartidos por las suites de solicitudes de registro.
 *
 * Negocios, ciudades, contactos y correos internos usados por los dobles de
 * prueba. Los specs no deben declarar estos literales.
 */

export const BUSINESS_NAME = 'Canchas El Estadio';
export const MESSY_BUSINESS_NAME = '  CANCHAS   EL ESTADIO ';
export const OTHER_BUSINESS_NAME = 'Club Norte';
export const BUSINESS_AND_CITY = 'Club Norte|Bogotá';
export const BUSINESS_WITH_HEADER_INJECTION = 'Sede Uno\nBcc: otro@ejemplo.com';

export const CITY = 'Bogotá';
export const OTHER_CITY = 'Medellín';
export const MESSY_CITY = '  MEDELLÍN ';
export const CITY_FILTER = 'Bogotá|Medellín';
export const MALICIOUS_CITY = "Río' <b>&</b>";

export const CONTACT_EMAIL = 'ana@sede.co';
export const ATTACKER_EMAIL = 'atacante@ejemplo.com';
export const COMMERCIAL_EMAIL = 'comercial@globalsport.co';
export const SALES_INBOX_EMAIL = 'sedes@globalsport.co';
export const CONTACT_PHONE = '+57 300 111 2233';
