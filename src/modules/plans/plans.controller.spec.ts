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
import { PlansController } from './plans.controller';
import type { PlansService } from './plans.service';
import type { CreatePlanDto } from './dto/create-plan.dto';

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

  it('delega la creación en PlansService.create con el DTO', async () => {
    const created = {
      id: 'plan-competencias',
      name: 'Plan competencias',
      benefits: [{ capability: 'eventos.gestionar', label: 'Competencias' }],
    };
    const create = jest.fn().mockResolvedValue(created);
    const controller = new PlansController({
      create,
    } as unknown as PlansService);
    const dto: CreatePlanDto = {
      name: 'Plan competencias',
      benefits: [{ capability: 'eventos.gestionar', label: 'Competencias' }],
    };

    await expect(controller.create(dto)).resolves.toEqual(created);
    expect(create).toHaveBeenCalledWith(dto);
  });
});
