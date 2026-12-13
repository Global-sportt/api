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

const ACTIONS = {
  'booking.create': ['booking', 'create', 'booking:create'],
  'booking.approve': ['booking', 'confirm', 'booking:confirm'],
  'booking.deny': ['booking', 'cancel', 'booking:cancel'],
  'booking.status': ['booking', 'manage', 'booking:manage'],
  'booking.payment-link': ['booking', 'manage', 'booking:manage'],
  'booking.payment-reminder': ['booking', 'manage', 'booking:manage'],
  'booking.payment-method': ['booking', 'manage', 'booking:manage'],
  'credit.create': ['credit', 'manage', 'credit:manage'],
  'credit.payment': ['credit', 'manage', 'credit:manage'],
  'credit.close': ['credit', 'manage', 'credit:manage'],
  'day.close': ['day', 'close', 'day:close'],
  'day.reopen': ['day', 'close', 'day:close'],
  'shift.read': ['shift', 'read', 'shift:read'],
  'shift.open': ['shift', 'open', 'shift:open'],
  'shift.close': ['shift', 'close', 'shift:close'],
  'shift.reopen': ['shift', 'reopen', 'shift:reopen'],
  'shift.reassign': ['shift', 'reassign', 'shift:reassign'],
  'establishment.update': ['establishment', 'update', 'establishment:update'],
  'establishment.transfer-key': [
    'establishment',
    'transfer-key',
    'establishment:transfer-key',
  ],
  'establishment.suspend': [
    'establishment',
    'suspend',
    'establishment:suspend',
  ],
  'membership.manage': ['membership', 'manage', 'membership:manage'],
  'space.create': ['space', 'create', 'space:create'],
  'space.update': ['space', 'update', 'space:update'],
  'space.delete': ['space', 'delete', 'space:delete'],
  'user.block': ['user', 'block', 'user:block'],
  'user.reset-password': ['user', 'reset-password', 'user:reset-password'],
  'payment.settle': ['payment', 'settle', 'payment:settle'],
} as const satisfies Record<
  string,
  readonly [resource: string, action: string, permission: PermissionCode]
>;

export const UI_ACTIONS: readonly UiActionDefinition[] = Object.entries(
  ACTIONS,
).map(([id, [resource, action, permission]]) => ({
  id,
  resource,
  action,
  permission,
}));

export type UiActionId = keyof typeof ACTIONS;
