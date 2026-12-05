import { PermissionScope } from '@prisma/client';
import type { CerbosPrincipal, CerbosResource } from './cerbos.client';
import {
  BOOKING_STATES,
  buildGoldenMatrix,
  principalFor,
  statesForAction,
  transitionAllows,
} from './golden-matrix';
import { UI_ACTIONS } from './ui-actions';

const action = (id: string) => {
  const found = UI_ACTIONS.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`Acción desconocida: ${id}`);
  return found;
};

function permissionsOf(principal: CerbosPrincipal): Record<string, string> {
  return (principal.attr?.permissions ?? {}) as Record<string, string>;
}

const fakeCheck = async (
  principal: CerbosPrincipal,
  resource: CerbosResource,
  actionName: string,
): Promise<boolean> =>
  `${resource.kind}:${actionName}` in permissionsOf(principal);

describe('golden matrix', () => {
  it('mantiene los siete estados de reserva como dimensión', () => {
    expect(statesForAction(action('booking.approve'))).toEqual([
      ...BOOKING_STATES,
    ]);
    expect(statesForAction(action('booking.create'))).toEqual(['none']);
    expect(statesForAction(action('user.block'))).toEqual([
      'target-staff',
      'target-owner',
    ]);
  });

  it('solo permite confirmar una reserva pendiente de pago', () => {
    expect(transitionAllows('booking.approve', 'pending_payment')).toBe(true);
    expect(transitionAllows('booking.approve', 'confirmed')).toBe(false);
  });

  it('combina la decisión de Cerbos con la transición de estado', async () => {
    const matrix = await buildGoldenMatrix(fakeCheck, 'sha256:test');

    const pending = matrix.cells.find(
      (cell) =>
        cell.action === 'booking.approve' &&
        cell.state === 'pending_payment' &&
        cell.role === 'staff',
    );
    const confirmed = matrix.cells.find(
      (cell) =>
        cell.action === 'booking.approve' &&
        cell.state === 'confirmed' &&
        cell.role === 'staff',
    );
    const player = matrix.cells.find(
      (cell) =>
        cell.action === 'booking.approve' &&
        cell.state === 'pending_payment' &&
        cell.role === 'player',
    );

    expect(pending).toMatchObject({
      policyAllowed: true,
      transitionAllowed: true,
      allowed: true,
    });
    expect(confirmed).toMatchObject({
      policyAllowed: true,
      transitionAllowed: false,
      allowed: false,
    });
    expect(player).toMatchObject({
      policyAllowed: false,
      transitionAllowed: true,
      allowed: false,
    });
  });

  it('modela el bloqueo de un owner objetivo como no permitido', async () => {
    const checkWithTargetRules = async (
      principal: CerbosPrincipal,
      resource: CerbosResource,
      actionName: string,
    ): Promise<boolean> => {
      if (
        resource.kind === 'user' &&
        actionName === 'block' &&
        resource.attr?.targetIsOwner === true
      ) {
        return false;
      }
      return fakeCheck(principal, resource, actionName);
    };

    const matrix = await buildGoldenMatrix(checkWithTargetRules, 'sha256:test');
    const ownerActor = matrix.cells.find(
      (cell) =>
        cell.action === 'user.block' &&
        cell.state === 'target-owner' &&
        cell.role === 'owner',
    );

    expect(ownerActor?.policyAllowed).toBe(false);
    expect(ownerActor?.allowed).toBe(false);
  });

  it('el Maestro recibe todos los códigos con alcance platform', () => {
    const principal = principalFor('platform-admin');
    const permissions = permissionsOf(principal);

    expect(permissions['establishment:create']).toBe(PermissionScope.platform);
    expect(permissions['payment:settle']).toBe(PermissionScope.platform);
    expect(principal.attr?.isPlatformAdmin).toBe(true);
  });
});
