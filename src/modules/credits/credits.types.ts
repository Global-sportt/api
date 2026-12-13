import type { CreditStatus, PaymentMethod } from '@prisma/client';

export interface CreditDebtorDto {
  userId: string;
  name: string | null;
  nationalId: string | null;
}

export interface CreditSpaceDto {
  id: string;
  name: string;
}

export interface CreditPaymentDto {
  id: string;
  amountMinor: string;
  paymentMethod: PaymentMethod;
  paidAt: string;
  note: string | null;
  /**
   * Autor del abono. Queda en `null` si la cuenta del usuario se eliminó: el
   * abono es un asiento contable y no se borra con su autor.
   */
  createdByUserId: string | null;
  createdAt: string;
}

export interface CreditListItemDto {
  id: string;
  establishmentId: string;
  bookingId: string;
  bookingPublicCode: string;
  debtor: CreditDebtorDto;
  space: CreditSpaceDto;
  startsAt: string;
  endsAt: string;
  totalMinor: string;
  paidMinor: string;
  balanceMinor: string;
  currency: string;
  status: CreditStatus;
  createdAt: string;
  closedAt: string | null;
}

export interface CreditDetailDto extends CreditListItemDto {
  payments: CreditPaymentDto[];
}

export interface PaginatedCreditsDto {
  items: CreditListItemDto[];
  nextCursor: string | null;
  hasMore: boolean;
}

export interface CreditExportResult {
  filename: string;
  content: Buffer;
}

export interface CreditCursor {
  createdAt: string;
  id: string;
}
