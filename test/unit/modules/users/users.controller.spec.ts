import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { UserStatus } from '@prisma/client';
import type { Request } from 'express';
import {
  AUTHORIZE_METADATA_KEY,
  type AuthorizeMetadata,
} from '@/common/authz/authorize.decorator';
import type { AuthenticatedPrincipal } from '@/common/types/express';
import type {
  AdminUsersService,
} from '@/modules/auth/services/admin-users.service';
import { AdminUsersController } from '@/modules/users/users.controller';
import type { UserStatusService } from '@/modules/users/user-status.service';
import { RESIDENCE_CITY, SECRET_FIRST_NAME, SHORT_EMAIL } from './mocks/user-fixtures';


const SUBJECT = AdminUsersController.prototype as unknown as Record<
  string,
  (...args: unknown[]) => unknown
>;

function metadataFor(handler: string): AuthorizeMetadata | undefined {
  return Reflect.getMetadata(AUTHORIZE_METADATA_KEY, SUBJECT[handler]) as
    | AuthorizeMetadata
    | undefined;
}

describe('AdminUsersController', () => {
  const adminUsers = {
    list: jest.fn(),
    setPassword: jest.fn(),
  };
  const userStatus = { changePlatformStatus: jest.fn() };
  const controller = new AdminUsersController(
    adminUsers as unknown as AdminUsersService,
    userStatus as unknown as UserStatusService,
  );

  beforeEach(() => {
    jest.resetAllMocks();
  });

  it('declara GET / con user:read', () => {
    expect(Reflect.getMetadata(PATH_METADATA, SUBJECT.list)).toBe('/');
    expect(Reflect.getMetadata(METHOD_METADATA, SUBJECT.list)).toBe(
      RequestMethod.GET,
    );
    expect(metadataFor('list')).toEqual({
      resourceKind: 'user',
      action: 'read',
      permission: 'user:read',
    });
  });

  it('lista usuarios sin datos de identidad sensibles', async () => {
    adminUsers.list.mockResolvedValue([
      {
        id: 'u-1',
        email: SHORT_EMAIL,
        status: 'active',
        emailVerified: true,
        displayName: 'A',
        firstName: SECRET_FIRST_NAME,
        nationalId: '123',
        lastName: 'X',
        residenceAddress: 'Oculta',
        residenceCity: RESIDENCE_CITY,
        residenceCountry: 'CO',
        residenceCityCode: '11001',
        birthDate: '1990-01-01',
        sex: 'masculino',
        avatarUrl: null,
        locale: 'es-CO',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ]);

    await expect(controller.list()).resolves.toEqual([
      {
        id: 'u-1',
        email: SHORT_EMAIL,
        status: 'active',
        emailVerified: true,
        displayName: 'A',
        avatarUrl: null,
        locale: 'es-CO',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ]);
    expect(adminUsers.list).toHaveBeenCalled();
  });

  it('declara POST :userId/password con user:reset-password', () => {
    expect(Reflect.getMetadata(PATH_METADATA, SUBJECT.setPassword)).toBe(
      ':userId/password',
    );
    expect(Reflect.getMetadata(METHOD_METADATA, SUBJECT.setPassword)).toBe(
      RequestMethod.POST,
    );
    expect(metadataFor('setPassword')).toEqual({
      resourceKind: 'user',
      action: 'reset-password',
      permission: 'user:reset-password',
    });
  });

  it('restablece contraseña y pasa metadata de la petición', async () => {
    const principal: AuthenticatedPrincipal = {
      userId: 'admin-1',
      sessionId: 'session-1',
      client: 'web',
    };
    const req = {
      headers: { 'x-request-id': 'req-42' },
      ip: '127.0.0.1',
    } as unknown as Request;
    adminUsers.setPassword.mockResolvedValue({ message: 'ok' });

    await expect(
      controller.setPassword(principal, 'target-1', { password: 'x' }, req),
    ).resolves.toEqual({ message: 'ok' });

    expect(adminUsers.setPassword).toHaveBeenCalledWith(
      'admin-1',
      'target-1',
      'x',
      expect.any(Object),
    );
  });

  it('declara PATCH :userId/status con user:block', () => {
    expect(Reflect.getMetadata(PATH_METADATA, SUBJECT.changeStatus)).toBe(
      ':userId/status',
    );
    expect(Reflect.getMetadata(METHOD_METADATA, SUBJECT.changeStatus)).toBe(
      RequestMethod.PATCH,
    );
    expect(metadataFor('changeStatus')).toEqual({
      resourceKind: 'user',
      action: 'block',
      permission: 'user:block',
    });
  });

  it('cambia el estado de plataforma vía UserStatusService', async () => {
    const principal: AuthenticatedPrincipal = {
      userId: 'admin-1',
      sessionId: 'session-1',
      client: 'web',
    };
    userStatus.changePlatformStatus.mockResolvedValue({
      id: 'target-1',
      status: UserStatus.suspended,
    });

    await expect(
      controller.changeStatus('target-1', principal, {
        status: UserStatus.suspended,
      }),
    ).resolves.toEqual({ id: 'target-1', status: UserStatus.suspended });

    expect(userStatus.changePlatformStatus).toHaveBeenCalledWith(
      'admin-1',
      'target-1',
      UserStatus.suspended,
    );
  });
});