import { BookingStatus, PaymentMethod, Prisma } from '@prisma/client';
import type { PrismaService } from '@/prisma/prisma.service';
import type { PaymentGroup } from './payments.types';

export interface PaymentLedgerMovementJson {
  booking_id: string;
  public_code: string;
  space_id: string;
  space_name: string;
  player_id: string;
  player_display_name: string | null;
  starts_at: string;
  ends_at: string;
  status: BookingStatus;
  payment_method: PaymentMethod;
  total_minor: string;
  discount_minor: string;
  currency: string;
  updated_at: string;
}

export interface PaymentLedgerSqlResult {
  groups: Array<{
    status: BookingStatus;
    payment_method: PaymentMethod;
    count: number;
    total_minor: string;
  }>;
  totals_by_payment_method: Partial<
    Record<PaymentMethod, { count: number; total_minor: string }>
  >;
  cancelled_in_range?: { count: number; total_minor: string };
  movements: PaymentLedgerMovementJson[];
}

export interface PaymentLedgerMovementRow {
  id: string;
  publicCode: string;
  startsAt: Date;
  endsAt: Date;
  status: BookingStatus;
  paymentMethod: PaymentMethod;
  totalMinor: bigint;
  discountMinor: bigint;
  currency: string;
  updatedAt: Date;
  space: { id: string; name: string };
  player: { id: string; profile: { displayName: string | null } | null };
}

export interface QueryEstablishmentPaymentMovementsInput {
  establishmentId: string;
  paymentMethod?: PaymentMethod;
  fromInstant?: Date;
  toInstant?: Date;
  status?: BookingStatus;
  spaceId?: string;
  includeMovements: boolean;
  includeGroups?: boolean;
  includeCollectedTotals?: boolean;
  movementsLimit?: number | null;
  cursorStartsAt?: Date;
  cursorBookingId?: string;
}

export async function queryEstablishmentPaymentMovements(
  prisma: PrismaService,
  input: QueryEstablishmentPaymentMovementsInput,
): Promise<PaymentLedgerSqlResult> {
  const rows = await prisma.$queryRaw<Array<{ result: PaymentLedgerSqlResult }>>(
    Prisma.sql`
      SELECT get_establishment_payment_movements(
        ${input.establishmentId}::uuid,
        ${paymentMethodSql(input.paymentMethod)},
        ${instantSql(input.fromInstant)},
        ${instantSql(input.toInstant)},
        ${statusSql(input.status)},
        ${uuidSql(input.spaceId)},
        ${input.includeMovements},
        ${input.includeGroups ?? true},
        ${input.includeCollectedTotals ?? true},
        ${movementsLimitSql(input.movementsLimit)},
        ${instantSql(input.cursorStartsAt)},
        ${uuidSql(input.cursorBookingId)}
      ) AS result
    `,
  );

  const payload = rows[0]?.result;
  if (!payload) {
    return { groups: [], totals_by_payment_method: {}, movements: [] };
  }

  return {
    groups: payload.groups ?? [],
    totals_by_payment_method: payload.totals_by_payment_method ?? {},
    cancelled_in_range: payload.cancelled_in_range,
    movements: payload.movements ?? [],
  };
}

const ZERO_METHOD_TOTAL = { count: 0, total_minor: '0' } as const;

export function collectedTotalsByMethodFromSql(
  partial: PaymentLedgerSqlResult['totals_by_payment_method'],
): Record<PaymentMethod, { count: number; totalMinor: string }> {
  return {
    [PaymentMethod.cash]: toMethodTotal(partial.cash),
    [PaymentMethod.transfer]: toMethodTotal(partial.transfer),
    [PaymentMethod.card]: toMethodTotal(partial.card),
  };
}

export function paymentGroupsFromLedgerSql(
  groups: PaymentLedgerSqlResult['groups'],
): PaymentGroup[] {
  return groups.map((group) => ({
    status: group.status,
    paymentMethod: group.payment_method,
    count: group.count,
    totalMinor: BigInt(group.total_minor),
  }));
}

export function movementRowsFromLedgerSql(
  movements: PaymentLedgerMovementJson[],
): PaymentLedgerMovementRow[] {
  return movements.map((movement) => ({
    id: movement.booking_id,
    publicCode: movement.public_code,
    startsAt: new Date(movement.starts_at),
    endsAt: new Date(movement.ends_at),
    status: movement.status,
    paymentMethod: movement.payment_method,
    totalMinor: BigInt(movement.total_minor),
    discountMinor: BigInt(movement.discount_minor),
    currency: movement.currency,
    updatedAt: new Date(movement.updated_at),
    space: { id: movement.space_id, name: movement.space_name },
    player: {
      id: movement.player_id,
      profile: { displayName: movement.player_display_name },
    },
  }));
}

function toMethodTotal(
  value: { count: number; total_minor: string } | undefined,
): { count: number; totalMinor: string } {
  if (!value) {
    return { count: ZERO_METHOD_TOTAL.count, totalMinor: ZERO_METHOD_TOTAL.total_minor };
  }
  return { count: value.count, totalMinor: value.total_minor };
}

function paymentMethodSql(method?: PaymentMethod): Prisma.Sql {
  return method
    ? Prisma.sql`${method}::"PaymentMethod"`
    : Prisma.sql`NULL::"PaymentMethod"`;
}

function statusSql(status?: BookingStatus): Prisma.Sql {
  return status
    ? Prisma.sql`${status}::"BookingStatus"`
    : Prisma.sql`NULL::"BookingStatus"`;
}

function uuidSql(id?: string): Prisma.Sql {
  return id ? Prisma.sql`${id}::uuid` : Prisma.sql`NULL::uuid`;
}

function instantSql(instant?: Date): Prisma.Sql {
  return instant
    ? Prisma.sql`${instant}::timestamptz`
    : Prisma.sql`NULL::timestamptz`;
}

function movementsLimitSql(limit?: number | null): Prisma.Sql {
  return limit != null
    ? Prisma.sql`${limit}::int`
    : Prisma.sql`NULL::int`;
}