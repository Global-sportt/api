import { PermissionScope } from '@prisma/client';
import type {
  CerbosPrincipal,
  CerbosResource,
} from './cerbos.client';
import {
  OWNER_GRANT_CODES,
  PERMISSION_CATALOG,
  PLAYER_GRANT_CODES,
  PLATFORM_ADMIN_GRANT_CODES,
  STAFF_GRANT_CODES,
  type PermissionCode,
  type PermissionDefinition,
} from './permissions';
import { UI_ACTIONS, type UiActionDefinition } from './ui-actions';

export const MATRIX_ROLES = [
  'player',
  'staff',
  'owner',
  'platform-admin',
] as const;
export type MatrixRole = (typeof MATRIX_ROLES)[number];

export const BOOKING_STATES = [
  'pending_payment',
  'confirmed',
  'checked_in',
  'completed',
  'cancelled',
  'expired',
  'no_show',
] as const;

const EXPIRED_HOLD = 'pending_payment_expired';
const CARD_HOLD = 'pending_payment_card';
const TRANSFER_HOLD = 'pending_payment_transfer';

const DAY_STATES = ['day-open', 'day-closed', 'day-reopened'] as const;

const ROLE_GRANTS: Record<MatrixRole, readonly PermissionCode[]> = {
  player: PLAYER_GRANT_CODES,
  staff: unique([...PLAYER_GRANT_CODES, ...STAFF_GRANT_CODES]),
  owner: unique([...PLAYER_GRANT_CODES, ...OWNER_GRANT_CODES]),
  'platform-admin': PLATFORM_ADMIN_GRANT_CODES,
};

const CATALOG_BY_CODE: Map<string, PermissionDefinition> = new Map(
  PERMISSION_CATALOG.map((permission) => [permission.code, permission]),
);

export interface GoldenMatrixCell {
  role: MatrixRole;
  action: string;
  permission: PermissionCode;
  state: string;
  policyAllowed: boolean;
  transitionAllowed: boolean;
  allowed: boolean;
}

export interface GoldenMatrix {
  schemaVersion: 1;
  pdp: 'cerbos';
  policiesHash: string;
  roles: readonly MatrixRole[];
  cells: GoldenMatrixCell[];
}

/**
 * Matriz de decisión real contra el PDP. `policyAllowed` es lo que Cerbos
 * responde; `transitionAllowed` es la regla de negocio del estado de la
 * reserva. `allowed` es la conjunción: la UI no debe ofrecer una acción si
 * cualquiera de las dos capas la rechaza.
 */
export async function buildGoldenMatrix(
  check: (
    principal: CerbosPrincipal,
    resource: CerbosResource,
    action: string,
  ) => Promise<boolean>,
  policiesHash: string,
): Promise<GoldenMatrix> {
  const cells: GoldenMatrixCell[] = [];

  for (const action of UI_ACTIONS) {
    for (const state of statesForAction(action)) {
      for (const role of MATRIX_ROLES) {
        const principal = principalFor(role);
        const policyAllowed = await check(
          principal,
          resourceFor(action, state, principal),
          action.action,
        );
        const transitionAllowed = transitionAllows(action.id, state);

        cells.push({
          role,
          action: action.id,
          permission: action.permission,
          state,
          policyAllowed,
          transitionAllowed,
          allowed: policyAllowed && transitionAllowed,
        });
      }
    }
  }

  return {
    schemaVersion: 1,
    pdp: 'cerbos',
    policiesHash,
    roles: MATRIX_ROLES,
    cells,
  };
}

export function statesForAction(action: UiActionDefinition): string[] {
  if (action.id === 'booking.create') return ['none'];
  if (
    action.id === 'booking.payment-link' ||
    action.id === 'booking.payment-reminder'
  ) {
    return [
      CARD_HOLD,
      TRANSFER_HOLD,
      EXPIRED_HOLD,
      ...BOOKING_STATES.filter((state) => state !== 'pending_payment'),
    ];
  }
  if (action.id.startsWith('booking.')) {
    return [...BOOKING_STATES, EXPIRED_HOLD];
  }
  if (action.id === 'day.close' || action.id === 'day.reopen') {
    return [...DAY_STATES];
  }
  if (action.id === 'shift.open') return ['shift-none'];
  if (action.id === 'shift.close' || action.id === 'shift.reassign') {
    return ['shift-open'];
  }
  if (action.id === 'shift.reopen') return ['shift-closed'];
  if (action.id === 'shift.read') return ['none'];
  if (action.id === 'user.block') return ['target-staff', 'target-owner'];
  return ['none'];
}

/**
 * Regla de transición de la API. Se mantiene aquí para que la matriz la haga
 * explícita; la fuente de verdad sigue siendo el servicio de reservas.
 */
export function transitionAllows(actionId: string, state: string): boolean {
  switch (actionId) {
    case 'booking.create':
      return state === 'none';
    case 'booking.approve':
      return state === 'pending_payment';
    case 'booking.deny':
      return state === 'pending_payment' || state === 'confirmed';
    case 'booking.status':
      return (
        state === 'pending_payment' ||
        state === 'confirmed' ||
        state === 'checked_in'
      );
    case 'booking.payment-link':
    case 'booking.payment-reminder':
      return state === CARD_HOLD;
    case 'booking.payment-method':
      return state === 'pending_payment';
    case 'day.close':
      return state === 'day-open' || state === 'day-reopened';
    case 'day.reopen':
      return state === 'day-closed';
    case 'shift.open':
      return state === 'shift-none';
    case 'shift.close':
    case 'shift.reassign':
      return state === 'shift-open';
    case 'shift.reopen':
      return state === 'shift-closed';
    default:
      return true;
  }
}

export function principalFor(role: MatrixRole): CerbosPrincipal {
  const permissions = Object.fromEntries(
    ROLE_GRANTS[role].map((code) => [code, scopeFor(role, code)]),
  );

  return {
    id: role === 'player' ? 'player-1' : `user-${role}`,
    roles: ['authenticated'],
    attr: {
      permissions,
      establishmentId: 'E1',
      membershipStatus: role === 'player' ? null : 'active',
      isPlatformAdmin: role === 'platform-admin',
    },
  };
}

export function resourceFor(
  action: UiActionDefinition,
  state: string,
  principal: CerbosPrincipal,
): CerbosResource {
  if (action.resource === 'booking') {
    const paymentMethod =
      state === TRANSFER_HOLD ? 'transfer' : 'card';
    const expired = state === EXPIRED_HOLD;
    const status = state.startsWith('pending_payment')
      ? 'pending_payment'
      : state;

    return {
      kind: 'booking',
      id: 'booking-1',
      attr: {
        establishmentId: 'E1',
        playerId: 'player-1',
        status,
        paymentMethod,
        expired,
      },
    };
  }

  if (action.resource === 'day') {
    return {
      kind: 'day',
      id: 'day-1',
      attr: {
        establishmentId: 'E1',
        localDate: '2026-12-05',
        closed: state === 'day-closed',
        reopened: state === 'day-reopened',
      },
    };
  }

  if (action.resource === 'shift') {
    return {
      kind: 'shift',
      id: 'shift-1',
      attr: {
        establishmentId: 'E1',
        localDate: '2026-12-05',
        status: state === 'shift-closed' ? 'closed' : 'open',
        responsibleUserId: 'user-staff',
      },
    };
  }

  if (action.id === 'user.block') {
    return {
      kind: 'user',
      id: 'user-target',
      attr: {
        establishmentId: 'E1',
        targetIsStaff: state === 'target-staff',
        targetIsOwner: state === 'target-owner',
        targetUserId: 'user-target',
      },
    };
  }

  return {
    kind: action.resource,
    id: `${action.resource}-1`,
    attr: {
      establishmentId: 'E1',
      targetUserId: principal.id,
    },
  };
}

function scopeFor(role: MatrixRole, code: PermissionCode): PermissionScope {
  if (role === 'platform-admin') return PermissionScope.platform;

  const definition = CATALOG_BY_CODE.get(code);
  if (!definition) {
    throw new Error(`Permiso fuera del catálogo: ${code}`);
  }

  if (role === 'player' && definition.allowedScopes.includes(PermissionScope.own)) {
    return PermissionScope.own;
  }

  if (definition.allowedScopes.includes(PermissionScope.establishment)) {
    return PermissionScope.establishment;
  }

  return PermissionScope.platform;
}

function unique(codes: readonly PermissionCode[]): PermissionCode[] {
  return [...new Set(codes)];
}
