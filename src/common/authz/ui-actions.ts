import type { PermissionCode } from './permissions';

/**
 * Acciones que la UI puede ofrecer. Cada una apunta al permiso que la API
 * exige; el front no traduce roles a permisos por su cuenta.
 *
 * Este archivo es la fuente de `contracts/ui-actions.json`. Al añadir una
 * acción, añádela también a la matriz dorada si depende del estado.
 */
export interface UiActionDefinition {
  id: string;
  resource: string;
  action: string;
  permission: PermissionCode;
}

export const UI_ACTIONS = [
  {
    id: 'booking.create',
    resource: 'booking',
    action: 'create',
    permission: 'booking:create',
  },
  {
    id: 'booking.approve',
    resource: 'booking',
    action: 'confirm',
    permission: 'booking:confirm',
  },
  {
    id: 'booking.deny',
    resource: 'booking',
    action: 'cancel',
    permission: 'booking:cancel',
  },
  {
    id: 'booking.status',
    resource: 'booking',
    action: 'manage',
    permission: 'booking:manage',
  },
  {
    id: 'booking.payment-link',
    resource: 'booking',
    action: 'manage',
    permission: 'booking:manage',
  },
  {
    id: 'booking.payment-reminder',
    resource: 'booking',
    action: 'manage',
    permission: 'booking:manage',
  },
  {
    id: 'booking.payment-method',
    resource: 'booking',
    action: 'manage',
    permission: 'booking:manage',
  },
  {
    id: 'day.close',
    resource: 'day',
    action: 'close',
    permission: 'day:close',
  },
  {
    id: 'day.reopen',
    resource: 'establishment',
    action: 'update',
    permission: 'establishment:update',
  },
  {
    id: 'establishment.update',
    resource: 'establishment',
    action: 'update',
    permission: 'establishment:update',
  },
  {
    id: 'establishment.transfer-key',
    resource: 'establishment',
    action: 'transfer-key',
    permission: 'establishment:transfer-key',
  },
  {
    id: 'establishment.suspend',
    resource: 'establishment',
    action: 'suspend',
    permission: 'establishment:suspend',
  },
  {
    id: 'membership.manage',
    resource: 'membership',
    action: 'manage',
    permission: 'membership:manage',
  },
  {
    id: 'space.create',
    resource: 'space',
    action: 'create',
    permission: 'space:create',
  },
  {
    id: 'space.update',
    resource: 'space',
    action: 'update',
    permission: 'space:update',
  },
  {
    id: 'space.delete',
    resource: 'space',
    action: 'delete',
    permission: 'space:delete',
  },
  {
    id: 'user.block',
    resource: 'user',
    action: 'block',
    permission: 'user:block',
  },
  {
    id: 'user.reset-password',
    resource: 'user',
    action: 'reset-password',
    permission: 'user:reset-password',
  },
  {
    id: 'payment.settle',
    resource: 'payment',
    action: 'settle',
    permission: 'payment:settle',
  },
] as const satisfies readonly UiActionDefinition[];

export type UiActionId = (typeof UI_ACTIONS)[number]['id'];
