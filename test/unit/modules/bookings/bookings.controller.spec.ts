// `BookingsService` pulls in the ESM-only Cerbos Prisma adapter; the route
// metadata unit test does not need it.
jest.mock('@cerbos/orm-prisma', () => ({ queryPlanToPrisma: jest.fn() }));

import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import {
  AUTHORIZE_METADATA_KEY,
  type AuthorizeMetadata,
} from '@/common/authz/authorize.decorator';
import type { AuthenticatedPrincipal } from '@/common/types/express';
import {
  EstablishmentBookingsController,
  MyBookingsController,
} from '@/modules/bookings/bookings.controller';
import type { BookingsService } from '@/modules/bookings/bookings.service';

const SUBJECT = EstablishmentBookingsController.prototype as unknown as Record<
  string,
  (...args: unknown[]) => unknown
>;

function metadataFor(handler: string): AuthorizeMetadata | undefined {
  return Reflect.getMetadata(AUTHORIZE_METADATA_KEY, SUBJECT[handler]) as
    | AuthorizeMetadata
    | undefined;
}

describe('EstablishmentBookingsController approve', () => {
  it('declara POST :bookingId/approve con booking:confirm', () => {
    expect(Reflect.getMetadata(PATH_METADATA, SUBJECT.approve)).toBe(
      ':bookingId/approve',
    );
    expect(Reflect.getMetadata(METHOD_METADATA, SUBJECT.approve)).toBe(
      RequestMethod.POST,
    );
    expect(metadataFor('approve')).toEqual({
      resourceKind: 'booking',
      action: 'confirm',
      permission: 'booking:confirm',
    });
  });

  it('delega en BookingsService.approve con actor, sede y reserva del path', async () => {
    const approve = jest.fn().mockResolvedValue({ status: 'confirmed' });
    const bookings = { approve } as unknown as BookingsService;
    const controller = new EstablishmentBookingsController(bookings);
    const user: AuthenticatedPrincipal = {
      userId: 'user-1',
      sessionId: 'session-1',
      client: 'web',
    };

    await expect(
      controller.approve(user, 'establishment-1', 'booking-1'),
    ).resolves.toEqual({ status: 'confirmed' });
    expect(approve).toHaveBeenCalledWith(
      'user-1',
      'establishment-1',
      'booking-1',
    );
  });

  it('declara POST :bookingId/deny con booking:cancel', () => {
    expect(Reflect.getMetadata(PATH_METADATA, SUBJECT.deny)).toBe(
      ':bookingId/deny',
    );
    expect(Reflect.getMetadata(METHOD_METADATA, SUBJECT.deny)).toBe(
      RequestMethod.POST,
    );
    expect(metadataFor('deny')).toEqual({
      resourceKind: 'booking',
      action: 'cancel',
      permission: 'booking:cancel',
    });
  });

  it('delega en BookingsService.deny con actor, sede y reserva del path', async () => {
    const deny = jest.fn().mockResolvedValue({ status: 'cancelled' });
    const bookings = { deny } as unknown as BookingsService;
    const controller = new EstablishmentBookingsController(bookings);
    const user: AuthenticatedPrincipal = {
      userId: 'user-1',
      sessionId: 'session-1',
      client: 'web',
    };

    await expect(
      controller.deny(user, 'establishment-1', 'booking-1'),
    ).resolves.toEqual({ status: 'cancelled' });
    expect(deny).toHaveBeenCalledWith(
      'user-1',
      'establishment-1',
      'booking-1',
    );
  });

  it('mantiene PATCH :bookingId/status con booking:manage', () => {
    expect(metadataFor('updateStatus')).toEqual({
      resourceKind: 'booking',
      action: 'manage',
      permission: 'booking:manage',
    });
  });

  it('declara GET :bookingId/with-player-contact con booking:read', () => {
    expect(Reflect.getMetadata(PATH_METADATA, SUBJECT.getWithPlayerContact)).toBe(
      ':bookingId/with-player-contact',
    );
    expect(Reflect.getMetadata(METHOD_METADATA, SUBJECT.getWithPlayerContact)).toBe(
      RequestMethod.GET,
    );
    expect(metadataFor('getWithPlayerContact')).toEqual({
      resourceKind: 'booking',
      action: 'read',
      permission: 'booking:read',
    });
  });

  it('delega getWithPlayerContact en BookingsService', async () => {
    const getWithPlayerContact = jest.fn().mockResolvedValue({ id: 'booking-1' });
    const controller = new EstablishmentBookingsController({
      getWithPlayerContact,
    } as unknown as BookingsService);
    const user: AuthenticatedPrincipal = {
      userId: 'user-1',
      sessionId: 'session-1',
      client: 'web',
    };

    await expect(
      controller.getWithPlayerContact(user, 'establishment-1', 'booking-1'),
    ).resolves.toEqual({ id: 'booking-1' });
    expect(getWithPlayerContact).toHaveBeenCalledWith(
      'user-1',
      'establishment-1',
      'booking-1',
    );
  });

  it('declara POST :bookingId/payment-link-email con booking:manage', () => {
    expect(Reflect.getMetadata(PATH_METADATA, SUBJECT.sendPaymentLinkEmail)).toBe(
      ':bookingId/payment-link-email',
    );
    expect(Reflect.getMetadata(METHOD_METADATA, SUBJECT.sendPaymentLinkEmail)).toBe(
      RequestMethod.POST,
    );
    expect(metadataFor('sendPaymentLinkEmail')).toEqual({
      resourceKind: 'booking',
      action: 'manage',
      permission: 'booking:manage',
    });
  });
});

describe('MyBookingsController transfer instructions', () => {
  const MY_SUBJECT = MyBookingsController.prototype as unknown as Record<
    string,
    (...args: unknown[]) => unknown
  >;

  it('declara GET :id/transfer-instructions con booking:read', () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, MY_SUBJECT.getTransferInstructions),
    ).toBe(':id/transfer-instructions');
    expect(
      Reflect.getMetadata(METHOD_METADATA, MY_SUBJECT.getTransferInstructions),
    ).toBe(RequestMethod.GET);
    expect(
      Reflect.getMetadata(
        AUTHORIZE_METADATA_KEY,
        MY_SUBJECT.getTransferInstructions,
      ),
    ).toEqual({
      resourceKind: 'booking',
      action: 'read',
      permission: 'booking:read',
    });
  });

  it('delega en BookingsService.getTransferInstructions con actor y reserva del path', async () => {
    const getTransferInstructions = jest
      .fn()
      .mockResolvedValue({ bookingId: 'booking-1', transferKey: 'llave' });
    const controller = new MyBookingsController({
      getTransferInstructions,
    } as unknown as BookingsService);
    const user: AuthenticatedPrincipal = {
      userId: 'user-1',
      sessionId: 'session-1',
      client: 'web',
    };

    await expect(
      controller.getTransferInstructions(user, 'booking-1'),
    ).resolves.toEqual({ bookingId: 'booking-1', transferKey: 'llave' });
    expect(getTransferInstructions).toHaveBeenCalledWith(
      'user-1',
      'booking-1',
    );
  });
});
