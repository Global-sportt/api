import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import {
  AUTHORIZE_METADATA_KEY,
  type AuthorizeMetadata,
} from '@/common/authz/authorize.decorator';
import { TenantGuard } from '@/common/guards/tenant.guard';
import {
  EstablishmentCapabilitiesController,
} from '@/modules/plans/establishment-capabilities.controller';
import type { PlansService } from '@/modules/plans/plans.service';
import { BASIC_PLAN_NAME, ESTABLISHMENT_ID } from './mocks/plan-fixtures';


const SUBJECT = EstablishmentCapabilitiesController.prototype as unknown as Record<
  string,
  (...args: unknown[]) => unknown
>;


describe('EstablishmentCapabilitiesController', () => {
  it('declara el prefijo de la sede', () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, EstablishmentCapabilitiesController),
    ).toBe('establishments/:establishmentId/capabilities');
  });

  it('declara GET / con establishment:read', () => {
    expect(Reflect.getMetadata(PATH_METADATA, SUBJECT.context)).toBe('/');
    expect(Reflect.getMetadata(METHOD_METADATA, SUBJECT.context)).toBe(
      RequestMethod.GET,
    );
    expect(
      Reflect.getMetadata(AUTHORIZE_METADATA_KEY, SUBJECT.context),
    ).toEqual<AuthorizeMetadata>({
      resourceKind: 'establishment',
      action: 'read',
      permission: 'establishment:read',
    });
  });

  it('valida el tenant antes de autorizar', () => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, EstablishmentCapabilitiesController),
    ).toEqual([TenantGuard, AuthorizationGuard]);
  });

  it('delega en PlansService.contextFor con la sede y el usuario', async () => {
    const payload = {
      establishmentId: ESTABLISHMENT_ID,
      plan: { id: 'basic', name: BASIC_PLAN_NAME },
      permissions: { 'establishment:read': 'establishment' },
      capabilities: ['eventos.gestionar'],
    };
    const contextFor = jest.fn().mockResolvedValue(payload);
    const controller = new EstablishmentCapabilitiesController({
      contextFor,
    } as unknown as PlansService);

    await expect(
      controller.context(ESTABLISHMENT_ID, {
        userId: 'user-1',
        sessionId: 'session-1',
        client: 'web',
      }),
    ).resolves.toEqual(payload);
    expect(contextFor).toHaveBeenCalledWith(ESTABLISHMENT_ID, 'user-1');
  });
});
