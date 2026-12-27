import { PermissionScope } from '@prisma/client';
import type {
  CerbosPrincipal,
  CerbosResource,
} from '@/common/authz/cerbos.client';
import {
  BOOKING_STATES,
  buildGoldenMatrix,
  principalFor,
  statesForAction,
  transitionAllows,
} from '@/common/authz/golden-matrix';
import { UI_ACTIONS } from '@/common/authz/ui-actions';
import { OWNER_SLUG, STAFF_SLUG } from '../mocks/common-fixtures';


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
  it('mantiene los estados de reserva, vencimiento y cierre como dimensiones', () => {
    expect(statesForAction(action('booking.approve'))).toEqual([
      ...BOOKING_STATES,
      'pending_payment_expired',
    ]);
    expect(statesForAction(action('booking.create'))).toEqual(['none']);
    expect(statesForAction(action('booking.payment-link'))).toEqual([
      'pending_payment_card',
      'pending_payment_transfer',
      'pending_payment_expired',
      ...BOOKING_STATES.filter((state) => state !== 'pending_payment'),
    ]);
    expect(statesForAction(action('day.close'))).toEqual([
      'day-open',
      'day-closed',
      'day-reopened',
    ]);
    expect(statesForAction(action('user.block'))).toEqual([
      'target-staff',
      'target-owner',
    ]);
  });

  it('solo permite confirmar una reserva pendiente de pago', () => {
    expect(transitionAllows('booking.approve', 'pending_payment')).toBe(true);
    expect(transitionAllows('booking.approve', 'confirmed')).toBe(false);
    expect(transitionAllows('booking.approve', 'pending_payment_expired')).toBe(
      false,
    );
  });

  it('exige tarjeta para el enlace y el recordatorio', () => {
    expect(transitionAllows('booking.payment-link', 'pending_payment_card')).toBe(
      true,
    );
    expect(
      transitionAllows('booking.payment-link', 'pending_payment_transfer'),
    ).toBe(false);
    expect(
      transitionAllows('booking.payment-reminder', 'pending_payment_transfer'),
    ).toBe(false);
  });

  it('distingue día abierto, cerrado y reabierto', () => {
    expect(transitionAllows('day.close', 'day-open')).toBe(true);
    expect(transitionAllows('day.close', 'day-closed')).toBe(false);
    expect(transitionAllows('day.close', 'day-reopened')).toBe(true);
    expect(transitionAllows('day.reopen', 'day-closed')).toBe(true);
    expect(transitionAllows('day.reopen', 'day-open')).toBe(false);
    expect(transitionAllows('day.reopen', 'day-reopened')).toBe(false);
  });

  it('combina la decisión de Cerbos con la transición de estado', async () => {
    const matrix = await buildGoldenMatrix(fakeCheck, 'sha256:test');

    const pending = matrix.cells.find(
      (cell) =>
        cell.action === 'booking.approve' &&
        cell.state === 'pending_payment' &&
        cell.role === STAFF_SLUG,
    );
    const confirmed = matrix.cells.find(
      (cell) =>
        cell.action === 'booking.approve' &&
        cell.state === 'confirmed' &&
        cell.role === STAFF_SLUG,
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
        cell.role === OWNER_SLUG,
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
