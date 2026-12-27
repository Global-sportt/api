import {
  CheckoutValidationController,
} from '@/modules/subscriptions/checkout-validation.controller';
import {
  BillingAdminController,
} from '@/modules/subscriptions/billing-admin.controller';
import {
  BillingCampaignsController,
  RedeemController,
} from '@/modules/subscriptions/billing-campaigns.controller';
import {
  MasterTransfersController,
  TransferReportsController,
} from '@/modules/subscriptions/transfer-reports.controller';
import { PATH_METADATA } from '@nestjs/common/constants';
import type { AuthenticatedPrincipal } from '@/common/types/express';
import {
  AUTHENTICATED_ONLY_METADATA_KEY,
} from '@/common/authz/authenticated-only.decorator';
import { AUTHORIZE_METADATA_KEY } from '@/common/authz/authorize.decorator';
import {
  EstablishmentSubscriptionsController,
  SubscriptionPlansController,
} from '@/modules/subscriptions/subscriptions.controller';
import { CHARGE_ID, CHARGE_ROW_ID } from './mocks/subscription-fixtures';
import { RECONCILIATION_REFERENCE } from './mocks/subscription-reconciliation.mock';
import { CAMPAIGN_CODE } from './mocks/billing-campaigns.mock';
import { BANK_REFERENCE } from './mocks/transfer-reports.mock';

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

describe('Controladores de facturación — delegación', () => {
  const actor = { userId: 'u-1' } as AuthenticatedPrincipal;
  const ID = CHARGE_ID;

  it('BillingAdminController delega cartera, intentos, incidencias y comisiones', async () => {
    const billing = {
      list: jest.fn().mockResolvedValue('list'),
      attempts: jest.fn().mockResolvedValue('attempts'),
      incident: jest.fn().mockResolvedValue('incident'),
      reportCharge: jest.fn().mockResolvedValue('review'),
      recordFee: jest.fn().mockResolvedValue('fee'),
      metrics: jest.fn().mockResolvedValue('metrics'),
    };
    const reconciliation = { checkMissing: jest.fn().mockResolvedValue({ result: 'pending' }) };
    const controller = new BillingAdminController(
      billing as never,
      reconciliation as never,
    );

    await expect(controller.check(ID, actor, { providerRef: RECONCILIATION_REFERENCE })).resolves.toEqual({
      result: 'pending',
    });
    expect(reconciliation.checkMissing).toHaveBeenCalledWith(ID, 'u-1', RECONCILIATION_REFERENCE);
    await expect(controller.list({ after: ID })).resolves.toBe('list');
    expect(billing.list).toHaveBeenCalledWith(ID);
    await expect(controller.reportCharge(ID, actor, { category: 'refund' })).resolves.toBe(
      'review',
    );
    expect(billing.reportCharge).toHaveBeenCalledWith(ID, 'u-1', 'refund');
    await expect(
      controller.recordFee(ID, actor, { amount: '1000', previous: null }),
    ).resolves.toBe('fee');
    expect(billing.recordFee).toHaveBeenCalledWith(ID, 'u-1', '1000', null);
    await expect(controller.metrics()).resolves.toBe('metrics');
    await expect(controller.attempts(ID, { after: undefined })).resolves.toBe('attempts');
    expect(billing.attempts).toHaveBeenCalledWith(ID, undefined);
    await expect(controller.incident(ID, actor, { category: 'transfer' })).resolves.toBe(
      'incident',
    );
    expect(billing.incident).toHaveBeenCalledWith(ID, 'u-1', 'transfer');
  });

  it('RedeemController y BillingCampaignsController delegan campañas y cupones', async () => {
    const campaigns = {
      offers: jest.fn().mockResolvedValue(['offer']),
      redeem: jest.fn().mockResolvedValue({ amountMinor: '44910' }),
      list: jest.fn().mockResolvedValue(['campaign']),
      create: jest.fn().mockResolvedValue({ id: 'camp-1' }),
    };
    const redeem = new RedeemController(campaigns as never);
    const admin = new BillingCampaignsController(campaigns as never);

    await expect(redeem.offers(ID)).resolves.toEqual(['offer']);
    expect(campaigns.offers).toHaveBeenCalledWith(ID);
    await expect(redeem.redeem(ID, actor, { code: CAMPAIGN_CODE })).resolves.toEqual({
      amountMinor: '44910',
    });
    expect(campaigns.redeem).toHaveBeenCalledWith(ID, 'u-1', CAMPAIGN_CODE);
    await expect(admin.list(actor)).resolves.toEqual(['campaign']);
    expect(campaigns.list).toHaveBeenCalledWith('u-1');
    const dto = {
      code: CAMPAIGN_CODE,
      planId: 'basic',
      percent: 10,
      maxUses: 10,
      minimumPaid: 0,
      recoveredOnly: false,
      startsAt: '2027-01-01T00:00:00.000Z',
      endsAt: '2027-02-01T00:00:00.000Z',
    };
    await expect(admin.create(actor, dto)).resolves.toEqual({ id: 'camp-1' });
    expect(campaigns.create).toHaveBeenCalledWith('u-1', dto);
  });

  it('TransferReportsController y MasterTransfersController delegan reportes y decisiones', async () => {
    const reports = {
      report: jest.fn().mockResolvedValue({ id: 'report-1', status: 'pending' }),
      pending: jest.fn().mockResolvedValue([]),
      decide: jest.fn().mockResolvedValue({ status: 'approved' }),
    };
    const venue = new TransferReportsController(reports as never);
    const master = new MasterTransfersController(reports as never);

    await expect(
      venue.report(ID, actor, { periodId: 'period-1', reference: BANK_REFERENCE }),
    ).resolves.toMatchObject({ status: 'pending' });
    expect(reports.report).toHaveBeenCalledWith(ID, 'u-1', 'period-1', BANK_REFERENCE);
    await expect(master.pending(actor)).resolves.toEqual([]);
    expect(reports.pending).toHaveBeenCalledWith('u-1');
    await expect(master.decide(ID, actor, { approve: true })).resolves.toEqual({
      status: 'approved',
    });
    expect(reports.decide).toHaveBeenCalledWith('u-1', ID, true);
  });

  it('CheckoutValidationController delega la validación del intento', async () => {
    const validation = {
      validate: jest.fn().mockResolvedValue({ chargeId: ID, valid: true }),
    };
    const controller = new CheckoutValidationController(validation as never);

    await expect(controller.validate(ID, CHARGE_ROW_ID)).resolves.toEqual({
      chargeId: ID,
      valid: true,
    });
    expect(validation.validate).toHaveBeenCalledWith(ID, CHARGE_ROW_ID);
  });
});
