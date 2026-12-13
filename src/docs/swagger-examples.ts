/**
 * Payloads used only as Swagger examples. They mirror the real shapes returned
 * by the services (`BookingResponse`, `PaymentsRecaudoResponse`,
 * `BookingNoticeResponse` and `CreateMyEstablishmentDto`) so the examples do
 * not drift from the implementation.
 */

const BOOKING_ID = '4f0b3d8a-2f8f-4f1a-9c2f-8b1f7a6d5e01';
const SPACE_ID = '8d2f6c1b-5a4e-4b7c-9f10-2e6d8c4a7b32';
const PLAYER_ID = 'c1a7e5d2-9b3f-4c6a-8e21-7d5b9f0a3c64';
const ESTABLISHMENT_ID = '2b9e4c7a-1d6f-4a8b-b3c5-9e0f2a7d4c18';

const SLOT = {
  startsAt: '2026-12-20T14:00:00.000Z',
  endsAt: '2026-12-20T15:00:00.000Z',
};

/** Request body of `POST /bookings`, one example per mandatory payment method. */
export const CREATE_BOOKING_EXAMPLES = {
  cash: {
    summary: 'Efectivo (pago obligatorio en la sede)',
    value: {
      spaceId: SPACE_ID,
      paymentMethod: 'cash',
      ...SLOT,
    },
  },
  transfer: {
    summary: 'Transferencia (requiere llave de la sede)',
    description:
      'La sede debe tener una llave de transferencias configurada. La reserva queda pending_payment y la llave se congela en la reserva.',
    value: {
      spaceId: SPACE_ID,
      paymentMethod: 'transfer',
      ...SLOT,
    },
  },
  card: {
    summary: 'Tarjeta (enlace de pago)',
    description:
      'La reserva nace pending_payment y el jugador paga en el checkout de DaviPay. La API nunca recibe datos de la tarjeta.',
    value: {
      spaceId: SPACE_ID,
      paymentMethod: 'card',
      ...SLOT,
    },
  },
};

/** Request body of `POST /establishments/:establishmentId/bookings` (tenant). */
export const CREATE_TENANT_BOOKING_EXAMPLES = {
  cash: {
    summary: 'Efectivo (pago obligatorio en la sede)',
    value: {
      playerId: PLAYER_ID,
      spaceId: SPACE_ID,
      paymentMethod: 'cash',
      ...SLOT,
    },
  },
  transfer: {
    summary: 'Transferencia (requiere llave de la sede)',
    value: {
      playerId: PLAYER_ID,
      spaceId: SPACE_ID,
      paymentMethod: 'transfer',
      ...SLOT,
    },
  },
  card: {
    summary: 'Tarjeta (enlace de pago)',
    value: {
      playerId: PLAYER_ID,
      spaceId: SPACE_ID,
      paymentMethod: 'card',
      ...SLOT,
    },
  },
};

/** 201 body of `POST /bookings` (real `BookingResponse`). */
export const BOOKING_RESPONSE_EXAMPLE = {
  id: BOOKING_ID,
  publicCode: 'RSV-7K4Q2M',
  establishmentId: ESTABLISHMENT_ID,
  spaceId: SPACE_ID,
  playerId: PLAYER_ID,
  createdByUserId: PLAYER_ID,
  startsAt: SLOT.startsAt,
  endsAt: SLOT.endsAt,
  status: 'pending_payment',
  paymentMethod: 'transfer',
  totalMinor: '8000000',
  currency: 'COP',
  expiresAt: '2026-12-20T13:10:00.000Z',
  lastPaymentReminderAt: null,
  lastPaymentLinkEmailAt: null,
  createdAt: '2026-12-13T14:00:05.000Z',
  updatedAt: '2026-12-13T14:00:05.000Z',
} as const;

/** Request body of `POST /me/establishments`: the llave is part of the alta. */
export const CREATE_MY_ESTABLISHMENT_EXAMPLE = {
  name: 'Cancha Norte',
  slug: 'cancha-norte',
  address: 'Calle 123 #45-67',
  city: 'Bogotá',
  contactEmail: 'contacto@cancha-norte.example',
  contactPhone: '+57 601 555 0101',
  sport: 'futbol',
  timezone: 'America/Bogota',
  currency: 'COP',
  transferKey: '**** **** **** 1234',
} as const;

/** 200 body of `GET /establishments/:id/payments/recaudo`. */
export const PAYMENTS_RECAUDO_EXAMPLE = {
  from: '2026-12-01',
  to: '2026-12-13',
  timezone: 'America/Bogota',
  currency: 'COP',
  totalsByPaymentMethod: {
    cash: { count: 12, totalMinor: '96000000' },
    transfer: { count: 5, totalMinor: '40000000' },
    card: { count: 9, totalMinor: '72000000' },
  },
  cancelledInRange: { count: 2, totalMinor: '16000000' },
  movements: [
    {
      bookingId: BOOKING_ID,
      publicCode: 'RSV-7K4Q2M',
      espacio: { id: SPACE_ID, name: 'Cancha 1' },
      jugador: { id: PLAYER_ID, displayName: 'Ana Torres' },
      startsAt: '2026-12-05T14:00:00.000Z',
      endsAt: '2026-12-05T15:00:00.000Z',
      status: 'cancelled',
      paymentMethod: 'transfer',
      totalMinor: '8000000',
      currency: 'COP',
      cancelledAt: '2026-12-04T18:22:10.000Z',
    },
    {
      bookingId: '9a6d1f33-7c58-4f0e-91b2-3d8e5c7a1f40',
      publicCode: 'RSV-9P1X8D',
      espacio: { id: SPACE_ID, name: 'Cancha 1' },
      jugador: { id: '5e2c8b7a-4d19-4f6c-8a03-1b7e9d2c6f55', displayName: null },
      startsAt: '2026-12-12T20:00:00.000Z',
      endsAt: '2026-12-12T21:00:00.000Z',
      status: 'confirmed',
      paymentMethod: 'cash',
      totalMinor: '8000000',
      currency: 'COP',
      cancelledAt: null,
    },
  ],
  nextCursor: null,
  hasMore: false,
  summary: {
    from: '2026-12-01',
    to: '2026-12-13',
    timezone: 'America/Bogota',
    currency: 'COP',
    totalBookings: 28,
    collected: {
      byMethod: {
        cash: { count: 12, totalMinor: '96000000' },
        transfer: { count: 5, totalMinor: '40000000' },
        card: { count: 9, totalMinor: '72000000' },
      },
      total: { count: 26, totalMinor: '208000000' },
    },
    cancelled: {
      byMethod: {
        cash: { count: 1, totalMinor: '8000000' },
        transfer: { count: 1, totalMinor: '8000000' },
        card: { count: 0, totalMinor: '0' },
      },
      total: { count: 2, totalMinor: '16000000' },
    },
    pendingPayment: { count: 0, totalMinor: '0' },
    expired: { count: 0, totalMinor: '0' },
  },
} as const;

/** 200 body of `GET /establishments/:establishmentId/day-close-notices`. */
export const DAY_CLOSE_NOTICES_EXAMPLE = {
  items: [
    {
      id: 'b6d9a0f4-1c2e-4a7b-9f30-5d8c6e2a1b47',
      date: '2026-12-12',
      establishmentId: ESTABLISHMENT_ID,
      title: 'Cierre del 2026-12-12',
      body: '12 reservas · 1 no-show · 2 canceladas · $ 540.000',
      url: `/establecimientos/${ESTABLISHMENT_ID}/cierres/2026-12-12`,
      createdAt: '2026-12-13T05:00:01.000Z',
    },
  ],
} as const;

/** 200 body of `GET /establishments/:establishmentId/booking-notices`. */
export const BOOKING_NOTICES_EXAMPLE = [
  {
    id: 'e4b1c9a2-6f38-4d70-9a51-0c2b7e8d3f19',
    status: 'delivered',
    attempts: 1,
    failureReason: null,
    nextAttemptAt: null,
    establishmentId: ESTABLISHMENT_ID,
    bookingId: BOOKING_ID,
    bookingPublicCode: 'RSV-7K4Q2M',
    space: { id: SPACE_ID, name: 'Cancha 1' },
    client: { id: PLAYER_ID, displayName: 'Ana Torres' },
    startsAt: SLOT.startsAt,
    endsAt: SLOT.endsAt,
    totalMinor: '8000000',
    currency: 'COP',
    paymentMethod: 'transfer',
    recipient: { role: 'staff', status: 'delivered' },
    createdAt: '2026-12-13T14:00:06.000Z',
  },
] as const;
