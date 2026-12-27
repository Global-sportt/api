import { SubscriptionPeriodStatus, SubscriptionStatus } from '@prisma/client';
import {
  ACTOR_ID,
  BASIC_MONTHLY_MINOR,
  CURRENCY,
  MASTER_EMAIL,
  PERIOD_ID,
  REPORT_ID,
  SUBSCRIPTION_ID,
  VENUE_ID,
  VENUE_NAME,
} from './subscription-fixtures';

/** Transferencias reportadas por la sede y su revisión por el Maestro. */

export const TRANSFER_NOW = new Date('2027-01-05T00:00:00.000Z');
export const TRANSFER_PERIOD_START = new Date('2027-01-01T00:00:00.000Z');
export const NEXT_CYCLE_START = new Date('2027-02-01T00:00:00.000Z');
export const BANK_REFERENCE = 'TRF001';
export const BANK_REFERENCE_INPUT = 'trf001';
export const TRANSFER_ACTOR = ACTOR_ID;
export const TRANSFER_VENUE = VENUE_ID;

export interface LockedPeriod {
  id: string;
  amountMinor: bigint;
  currency: string;
  subscriptionId: string;
  status: SubscriptionPeriodStatus;
  startsAt: Date;
  subscription: { status: SubscriptionStatus; currentPeriodEnd: Date | null };
}

export function lockedPeriod(overrides: Partial<LockedPeriod> = {}): LockedPeriod {
  return {
    id: PERIOD_ID,
    amountMinor: BASIC_MONTHLY_MINOR,
    currency: CURRENCY,
    subscriptionId: SUBSCRIPTION_ID,
    status: SubscriptionPeriodStatus.pending,
    startsAt: TRANSFER_PERIOD_START,
    subscription: {
      status: SubscriptionStatus.active,
      currentPeriodEnd: TRANSFER_PERIOD_START,
    },
    ...overrides,
  };
}

export function transferReportRow(overrides: Record<string, unknown> = {}) {
  return {
    id: REPORT_ID,
    periodId: PERIOD_ID,
    bankReference: BANK_REFERENCE,
    amountMinor: BASIC_MONTHLY_MINOR,
    currency: CURRENCY,
    status: 'pending',
    ...overrides,
  };
}

export function pendingTransferReport(overrides: Record<string, unknown> = {}) {
  return {
    id: REPORT_ID,
    bankReference: BANK_REFERENCE,
    amountMinor: BASIC_MONTHLY_MINOR,
    currency: CURRENCY,
    createdAt: TRANSFER_NOW,
    period: {
      status: SubscriptionPeriodStatus.pending,
      startsAt: TRANSFER_PERIOD_START,
      subscription: { establishment: { name: VENUE_NAME } },
    },
    ...overrides,
  };
}

export const MASTERS = [{ email: MASTER_EMAIL }];
