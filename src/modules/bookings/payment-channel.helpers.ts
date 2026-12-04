import { BookingStatus, PaymentMethod } from '@prisma/client';
import type { PrismaService } from '@/prisma/prisma.service';
import {
  PAYMENT_LINK_EMAIL_COOLDOWN_MS,
  PAYMENT_REMINDER_COOLDOWN_MS,
} from './booking.constants';

export async function revertBookingTimestampClaim(
  prisma: PrismaService,
  bookingId: string,
  establishmentId: string,
  field: 'lastPaymentReminderAt' | 'lastPaymentLinkEmailAt',
  claimedAt: Date,
  previousAt: Date | null,
): Promise<void> {
  await prisma.booking.updateMany({
    where: { id: bookingId, establishmentId, [field]: claimedAt },
    data: { [field]: previousAt },
  });
}

type PaymentLinkClaim =
  | { claimed: true; claimedAt: Date; previousAt: Date | null }
  | { claimed: false };

/** Mismo claim que el reenvío manual del tenant (también usado en el correo automático). */
export async function claimPaymentLinkEmailCooldown(
  prisma: PrismaService,
  bookingId: string,
  establishmentId: string,
  now = new Date(),
): Promise<PaymentLinkClaim> {
  const cooldownSince = new Date(now.getTime() - PAYMENT_LINK_EMAIL_COOLDOWN_MS);
  const previousAt = (
    await prisma.booking.findFirst({
      where: { id: bookingId, establishmentId },
      select: { lastPaymentLinkEmailAt: true },
    })
  )?.lastPaymentLinkEmailAt ?? null;

  const claimed = await prisma.booking.updateMany({
    where: {
      id: bookingId,
      establishmentId,
      status: BookingStatus.pending_payment,
      paymentMethod: PaymentMethod.card,
      lastPaymentLinkEmailAt: previousAt,
      OR: [
        { lastPaymentLinkEmailAt: null },
        { lastPaymentLinkEmailAt: { lte: cooldownSince } },
      ],
    },
    data: { lastPaymentLinkEmailAt: now },
  });

  if (claimed.count === 0) {
    return { claimed: false };
  }
  return { claimed: true, claimedAt: now, previousAt };
}

export { PAYMENT_REMINDER_COOLDOWN_MS, PAYMENT_LINK_EMAIL_COOLDOWN_MS };