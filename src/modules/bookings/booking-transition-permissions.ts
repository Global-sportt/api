import { BookingStatus } from '@prisma/client';
import type { PermissionCode } from '../../common/authz/permissions';

/**
 * Única tabla transición → permiso → ruta para las transiciones de reserva.
 *
 * Regla explícita: una transición puede alcanzarse por más de una ruta, pero
 * cada ruta exige su propio permiso y ninguno sustituye al otro.
 * `booking:confirm` no habilita `PATCH .../status` (exige `booking:manage`) y
 * `booking:manage` no habilita `POST .../approve` (exige `booking:confirm`).
 * El test de contrato de `authorization-registry.e2e-spec.ts` compara esta
 * tabla con el inventario real de rutas, y los tests Cerbos demuestran que un
 * principal con un solo permiso recibe DENY en la ruta ajena.
 */
export interface BookingRoutePermission {
  transition: string;
  permission: PermissionCode;
  /** `METODO /ruta` tal como lo reporta RoutePolicyRegistry. */
  route: string;
  statuses: readonly BookingStatus[];
  scope: 'own' | 'establishment' | 'platform';
}

export const BOOKING_ROUTE_PERMISSIONS: readonly BookingRoutePermission[] = [
  {
    transition: 'approve',
    permission: 'booking:confirm',
    route:
      'POST /establishments/:establishmentId/bookings/:bookingId/approve',
    statuses: [BookingStatus.confirmed],
    scope: 'establishment',
  },
  {
    transition: 'deny',
    permission: 'booking:deny',
    route: 'POST /establishments/:establishmentId/bookings/:bookingId/deny',
    statuses: [BookingStatus.cancelled],
    scope: 'establishment',
  },
  {
    transition: 'manage',
    permission: 'booking:manage',
    route: 'PATCH /establishments/:establishmentId/bookings/:bookingId/status',
    statuses: [
      BookingStatus.confirmed,
      BookingStatus.cancelled,
      BookingStatus.checked_in,
      BookingStatus.completed,
      BookingStatus.no_show,
    ],
    scope: 'establishment',
  },
  {
    transition: 'player-cancel',
    permission: 'booking:cancel',
    route: 'POST /me/bookings/:id/cancel',
    statuses: [BookingStatus.cancelled],
    scope: 'own',
  },
];
