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
import { PlansController } from '@/modules/plans/plans.controller';
import type { PlansService } from '@/modules/plans/plans.service';
import type { CreatePlanDto } from '@/modules/plans/dto/create-plan.dto';
import { BASIC_PLAN_NAME, EVENTS_PLAN_NAME, LABEL, PLAN_NAME } from './mocks/plan-fixtures';


const SUBJECT = PlansController.prototype as unknown as Record<
  string,
  (...args: unknown[]) => unknown
>;

describe('PlansController', () => {
  it('declara el prefijo admin/plans y el permiso plan:manage en la clase', () => {
    expect(Reflect.getMetadata(PATH_METADATA, PlansController)).toBe(
      'admin/plans',
    );
    expect(
      Reflect.getMetadata(AUTHORIZE_METADATA_KEY, PlansController),
    ).toEqual<AuthorizeMetadata>({
      resourceKind: 'plan',
      action: 'manage',
      permission: 'plan:manage',
    });
  });

  it('monta el AuthorizationGuard', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, PlansController)).toEqual([
      AuthorizationGuard,
    ]);
  });

  it('declara GET /admin/plans', () => {
    expect(Reflect.getMetadata(PATH_METADATA, SUBJECT.list)).toBe('/');
    expect(Reflect.getMetadata(METHOD_METADATA, SUBJECT.list)).toBe(
      RequestMethod.GET,
    );
  });

  it('declara GET /admin/plans/capabilities', () => {
    expect(Reflect.getMetadata(PATH_METADATA, SUBJECT.listCapabilities)).toBe(
      'capabilities',
    );
    expect(Reflect.getMetadata(METHOD_METADATA, SUBJECT.listCapabilities)).toBe(
      RequestMethod.GET,
    );
  });

  it('declara GET /admin/plans/:planId', () => {
    expect(Reflect.getMetadata(PATH_METADATA, SUBJECT.get)).toBe(':planId');
    expect(Reflect.getMetadata(METHOD_METADATA, SUBJECT.get)).toBe(
      RequestMethod.GET,
    );
  });

  it('declara POST /admin/plans', () => {
    expect(Reflect.getMetadata(PATH_METADATA, SUBJECT.create)).toBe('/');
    expect(Reflect.getMetadata(METHOD_METADATA, SUBJECT.create)).toBe(
      RequestMethod.POST,
    );
  });

  it('delega el listado en PlansService.list', async () => {
    const list = jest.fn().mockResolvedValue([]);
    const controller = new PlansController({ list } as unknown as PlansService);

    await expect(controller.list()).resolves.toEqual([]);
    expect(list).toHaveBeenCalledWith();
  });

  it('delega el detalle en PlansService.getById', async () => {
    const plan = {
      id: 'basic',
      name: BASIC_PLAN_NAME,
      benefits: [{ capability: 'eventos.gestionar', label: LABEL }],
    };
    const getById = jest.fn().mockResolvedValue(plan);
    const controller = new PlansController({
      getById,
    } as unknown as PlansService);

    await expect(controller.get('basic')).resolves.toEqual(plan);
    expect(getById).toHaveBeenCalledWith('basic');
  });

  it('delega el catálogo de capacidades en PlansService.listCapabilities', () => {
    const capabilities = [
      { code: 'eventos.gestionar', name: EVENTS_PLAN_NAME, description: '…' },
    ];
    const listCapabilities = jest.fn().mockReturnValue(capabilities);
    const controller = new PlansController({
      listCapabilities,
    } as unknown as PlansService);

    expect(controller.listCapabilities()).toEqual(capabilities);
    expect(listCapabilities).toHaveBeenCalledWith();
  });

  it('delega la creación en PlansService.create con el DTO', async () => {
    const created = {
      id: 'plan-competencias',
      name: PLAN_NAME,
      benefits: [{ capability: 'eventos.gestionar', label: LABEL }],
    };
    const create = jest.fn().mockResolvedValue(created);
    const controller = new PlansController({
      create,
    } as unknown as PlansService);
    const dto: CreatePlanDto = {
      name: PLAN_NAME,
      benefits: [{ capability: 'eventos.gestionar', label: LABEL }],
    };

    await expect(controller.create(dto)).resolves.toEqual(created);
    expect(create).toHaveBeenCalledWith(dto);
  });
});
