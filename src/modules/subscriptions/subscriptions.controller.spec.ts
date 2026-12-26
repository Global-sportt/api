import { CheckoutValidationController } from './checkout-validation.controller';
import { BillingAdminController } from './billing-admin.controller';
import { BillingCampaignsController, RedeemController } from './billing-campaigns.controller';
import { MasterTransfersController, TransferReportsController } from './transfer-reports.controller';
import { PATH_METADATA } from '@nestjs/common/constants';
import {
  AUTHENTICATED_ONLY_METADATA_KEY,
} from '@/common/authz/authenticated-only.decorator';
import { AUTHORIZE_METADATA_KEY } from '@/common/authz/authorize.decorator';
import {
  EstablishmentSubscriptionsController,
  SubscriptionPlansController,
} from './subscriptions.controller';

/**
 * Permission surface of the module. The route registry e2e covers the same
 * contract against a live AppModule; this unit check keeps the intent visible
 * without a database.
 */
function authorizeOf(
  handler: (...args: never[]) => unknown,
): { permission: string } | undefined {
  return Reflect.getMetadata(AUTHORIZE_METADATA_KEY, handler);
}

describe('Permisos de facturación',()=>{
  it.each([BillingAdminController,BillingCampaignsController,MasterTransfersController])(
    'reserva el panel a permisos de plataforma',controller=>{
      expect(Reflect.getMetadata(AUTHORIZE_METADATA_KEY,controller)?.permission).toBe('plan:manage');
    },
  );
  it.each([CheckoutValidationController.prototype.validate,RedeemController.prototype.redeem,RedeemController.prototype.offers,TransferReportsController.prototype.report])(
    'exige permisos sobre la sede',handler=>expect(authorizeOf(handler)?.permission).toBe('establishment:update'),
  );
});

describe('SubscriptionPlansController', () => {
  it('el catálogo exige plan:read sin permisos de administración', () => {
    const controller = SubscriptionPlansController.prototype;

    expect(Reflect.getMetadata(PATH_METADATA, SubscriptionPlansController)).toBe(
      'subscriptions',
    );
    for (const handler of [controller.listPlans, controller.getPlan]) {
      expect(Reflect.getMetadata(AUTHENTICATED_ONLY_METADATA_KEY, handler)).toBeUndefined();
      expect(authorizeOf(handler)?.permission).toBe('plan:read');
    }
  });
});

describe('EstablishmentSubscriptionsController', () => {
  const controller = EstablishmentSubscriptionsController.prototype;

  it('vive bajo el tenant de la sede', () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, EstablishmentSubscriptionsController),
    ).toBe('establishments/:establishmentId');
  });

  it('leer el plan y los consentimientos exige establishment:read', () => {
    expect(authorizeOf(controller.getCurrent)?.permission).toBe(
      'establishment:read',
    );
    expect(authorizeOf(controller.listConsents)?.permission).toBe(
      'establishment:read',
    );
  });

  it('contratar, promover, bajar y consentir exige establishment:update', () => {
    const writes = [
      controller.quoteUpgrade,
      controller.scheduleDowngrade,
      controller.grantConsent,
      controller.revokeConsent,
      controller.grantAutoChargeConsent,
      controller.revokeAutoChargeConsent,
      controller.attachPaymentMethod,
    ];

    for (const handler of writes) {
      expect(authorizeOf(handler)?.permission).toBe('establishment:update');
    }
  });

  it('ninguna ruta queda sin metadato de autorización', () => {
    const handlers = [
      controller.getCurrent,
      controller.quoteUpgrade,
      controller.scheduleDowngrade,
      controller.listConsents,
      controller.grantConsent,
      controller.revokeConsent,
      controller.grantAutoChargeConsent,
      controller.revokeAutoChargeConsent,
      controller.attachPaymentMethod,
    ];

    for (const handler of handlers) {
      expect(authorizeOf(handler)).toBeDefined();
    }
  });
});
