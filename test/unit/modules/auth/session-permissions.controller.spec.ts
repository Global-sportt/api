import { MembershipStatus, PermissionScope } from '@prisma/client';
import type { Request, Response } from 'express';
import type { AuthenticatedPrincipal } from '@/common/types/express';
import type {
  PermissionsSnapshotDto,
} from '@/modules/auth/dto/permissions-snapshot.dto';
import {
  SessionPermissionsController,
} from '@/modules/auth/session-permissions.controller';
import type {
  SessionPermissionsService,
} from '@/modules/auth/services/session-permissions.service';

const snapshot: PermissionsSnapshotDto = {
  version: 'sha256:abc',
  establishmentId: 'E1',
  role: 'owner',
  membershipStatus: MembershipStatus.active,
  isPlatformAdmin: false,
  permissions: { 'booking:read': PermissionScope.establishment },
};

function fakeResponse(): Response {
  const res = {
    setHeader: jest.fn(),
    status: jest.fn(),
    json: jest.fn(),
    end: jest.fn(),
  } as unknown as Response;
  jest.mocked(res.status).mockReturnValue(res);
  jest.mocked(res.json).mockReturnValue(res);
  jest.mocked(res.end).mockReturnValue(res);
  return res;
}

function fakeRequest(
  headers: Record<string, string | string[] | undefined> = {},
): Request {
  return { headers } as Request;
}

function build() {
  const service = {
    getSnapshot: jest.fn().mockResolvedValue(snapshot),
  } as unknown as SessionPermissionsService;
  return {
    controller: new SessionPermissionsController(service),
    service,
  };
}

const principal = { userId: 'user-1' } as AuthenticatedPrincipal;

describe('SessionPermissionsController', () => {
  it('devuelve 200 con el snapshot y las cabeceras de caché', async () => {
    const { controller, service } = build();
    const res = fakeResponse();
    const req = fakeRequest();

    await controller.snapshot(principal, {}, req, res);

    expect(service.getSnapshot).toHaveBeenCalledWith('user-1', undefined);
    expect(res.setHeader).toHaveBeenCalledWith(
      'Cache-Control',
      'private, no-cache',
    );
    expect(res.setHeader).toHaveBeenCalledWith(
      'Vary',
      'Authorization, Cookie',
    );
    expect(res.setHeader).toHaveBeenCalledWith('ETag', '"sha256:abc"');
    expect(res.setHeader).toHaveBeenCalledWith(
      'X-Permissions-Version',
      'sha256:abc',
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(snapshot);
    expect(res.end).not.toHaveBeenCalled();
  });

  it('devuelve 304 para ETag fuerte, débil, comodín y múltiple', async () => {
    for (const header of [
      '"sha256:abc"',
      'W/"sha256:abc"',
      '*',
      ['"otro"', '"sha256:abc"'],
    ]) {
      const { controller } = build();
      const res = fakeResponse();

      await controller.snapshot(
        principal,
        {},
        fakeRequest({ 'if-none-match': header }),
        res,
      );

      expect(res.status).toHaveBeenCalledWith(304);
      expect(res.end).toHaveBeenCalled();
      expect(res.json).not.toHaveBeenCalled();
    }
  });

  it('no confunde una coma dentro de comillas con el comodín', async () => {
    const { controller } = build();
    const res = fakeResponse();

    await controller.snapshot(
      principal,
      {},
      fakeRequest({ 'if-none-match': '"a,*,b"' }),
      res,
    );

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(snapshot);
  });

  it('devuelve 200 si el If-None-Match no coincide', async () => {
    const { controller } = build();
    const res = fakeResponse();

    await controller.snapshot(
      principal,
      {},
      fakeRequest({ 'if-none-match': '"sha256:otro"' }),
      res,
    );

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(snapshot);
  });
});
