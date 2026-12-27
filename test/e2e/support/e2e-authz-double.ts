import {
  PLAN_KIND,
  type AuthorizationService,
  type AuthorizedPrincipal,
  type QueryPlan,
} from '@/common/authz/authorization.types';

/**
 * In-process PDP double for the default e2e run (`E2E_REAL_CERBOS != 1`).
 *
 * It mirrors the scope semantics of the Cerbos resource policies
 * (`cerbos/policies/*.yaml`): a `platform` scope allows any resource, an
 * `establishment` scope compares `resource.establishmentId` with the
 * principal's tenant, and an `own` scope compares `resource.playerId` with the
 * principal id. Anything else is denied.
 *
 * All three surfaces are implemented on purpose:
 *
 * - `can` is what the services call when they re-evaluate the real resource
 *   (e.g. `/me/bookings/:id` after the guard ran with a synthetic one).
 * - `decide` is what the guard calls when the adapter exposes it, so a double
 *   without it would make `jest.spyOn(authorization, 'decide')` throw and
 *   would also hide the guard's correlation path.
 * - `plan` is translated into SQL by the paginated list endpoints
 *   (`bookings.service.planFilter`). A double that answers `ALWAYS_DENIED`
 *   there empties `/me/bookings` and the tenant booking list even when the
 *   policy says the caller may read their own bookings, so the plan must be
 *   derived from the same scope table as `can`.
 */
export function buildE2eAuthzService(): AuthorizationService {
  return {
    async can(principal, resourceKind, action, resource): Promise<boolean> {
      return allows(principal, resourceKind, action, resource);
    },

    async decide(principal, resourceKind, action, resource): Promise<{ allowed: boolean }> {
      return { allowed: allows(principal, resourceKind, action, resource) };
    },

    async plan(principal, resourceKind, action): Promise<QueryPlan> {
      const scope = principal.permissions[`${resourceKind}:${action}`];
      if (!scope) return { kind: PLAN_KIND.ALWAYS_DENIED };
      if (scope === 'platform') return { kind: PLAN_KIND.ALWAYS_ALLOWED };
      if (scope === 'establishment') {
        return {
          kind: PLAN_KIND.CONDITIONAL,
          condition: {
            expression: {
              operator: 'eq',
              operands: [
                { value: principal.establishmentId ?? null },
                { variable: 'request.resource.attr.establishmentId' },
              ],
            },
          },
        };
      }
      if (scope === 'own') {
        return {
          kind: PLAN_KIND.CONDITIONAL,
          condition: {
            expression: {
              operator: 'eq',
              operands: [
                { value: principal.userId },
                { variable: 'request.resource.attr.playerId' },
              ],
            },
          },
        };
      }
      return { kind: PLAN_KIND.ALWAYS_DENIED };
    },
  };
}

function allows(
  principal: AuthorizedPrincipal,
  resourceKind: string,
  action: string,
  resource?: Record<string, unknown>,
): boolean {
  const scope = principal.permissions[`${resourceKind}:${action}`];
  if (!scope) return false;
  if (scope === 'platform') return true;
  if (scope === 'establishment') {
    return (
      typeof principal.establishmentId === 'string' &&
      resource?.establishmentId === principal.establishmentId
    );
  }
  if (scope === 'own') {
    return resource?.playerId === principal.userId;
  }
  return false;
}
