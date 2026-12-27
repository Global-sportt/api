import { BookingStatus, ChatThreadKind } from '@prisma/client';
import {
  chatThreadState,
  decideChatReply,
} from '@/modules/chat/chat-access.policy';

const base = {
  kind: ChatThreadKind.booking,
  bookingStatus: BookingStatus.confirmed,
  establishmentSuspended: false,
  isOwner: false,
  isPlatformAdmin: false,
  isResponsibleAdmin: false,
};

describe('chatThreadState', () => {
  it('un hilo general abierto no se cierra por la reserva de contexto', () => {
    expect(
      chatThreadState({
        kind: ChatThreadKind.general,
        bookingStatus: BookingStatus.completed,
        establishmentSuspended: false,
      }),
    ).toEqual({ readOnly: false, closeReason: null });
  });

  it.each([
    BookingStatus.completed,
    BookingStatus.cancelled,
    BookingStatus.expired,
    BookingStatus.no_show,
  ])('una reserva %s deja el hilo de reserva en solo lectura', (status) => {
    expect(
      chatThreadState({
        kind: ChatThreadKind.booking,
        bookingStatus: status,
        establishmentSuspended: false,
      }),
    ).toEqual({ readOnly: true, closeReason: 'booking_closed' });
  });

  it.each([
    BookingStatus.pending_payment,
    BookingStatus.confirmed,
    BookingStatus.checked_in,
  ])('la reserva %s mantiene el hilo abierto', (status) => {
    expect(
      chatThreadState({
        kind: ChatThreadKind.booking,
        bookingStatus: status,
        establishmentSuspended: false,
      }),
    ).toEqual({ readOnly: false, closeReason: null });
  });

  it('una sede suspendida cierra cualquier hilo', () => {
    expect(
      chatThreadState({
        kind: ChatThreadKind.general,
        bookingStatus: null,
        establishmentSuspended: true,
      }),
    ).toEqual({ readOnly: true, closeReason: 'establishment_suspended' });
  });
});

describe('decideChatReply', () => {
  it('el cliente responde su hilo general abierto', () => {
    expect(
      decideChatReply({
        ...base,
        kind: ChatThreadKind.general,
        bookingStatus: null,
        side: 'client',
      }),
    ).toEqual({
      readOnly: false,
      closeReason: null,
      canReply: true,
      deniedReason: null,
    });
  });

  it('el cliente responde el hilo de una reserva vigente', () => {
    expect(decideChatReply({ ...base, side: 'client' })).toEqual({
      readOnly: false,
      closeReason: null,
      canReply: true,
      deniedReason: null,
    });
  });

  it('el cliente no responde una reserva terminada', () => {
    expect(
      decideChatReply({
        ...base,
        bookingStatus: BookingStatus.cancelled,
        side: 'client',
        isOwner: true,
        isResponsibleAdmin: true,
      }),
    ).toEqual({
      readOnly: true,
      closeReason: 'booking_closed',
      canReply: false,
      deniedReason: 'readonly',
    });
  });

  it('el staff responde el hilo general de su sede', () => {
    expect(
      decideChatReply({
        ...base,
        kind: ChatThreadKind.general,
        bookingStatus: null,
        side: 'establishment',
      }),
    ).toEqual({
      readOnly: false,
      closeReason: null,
      canReply: true,
      deniedReason: null,
    });
  });

  it('el staff que no es responsable no responde el hilo de reserva', () => {
    expect(decideChatReply({ ...base, side: 'establishment' })).toEqual({
      readOnly: false,
      closeReason: null,
      canReply: false,
      deniedReason: 'not_responsible',
    });
  });

  it('el responsable de la reserva responde aunque no sea dueño', () => {
    expect(
      decideChatReply({
        ...base,
        side: 'establishment',
        isResponsibleAdmin: true,
      }),
    ).toEqual({
      readOnly: false,
      closeReason: null,
      canReply: true,
      deniedReason: null,
    });
  });

  it('el dueño responde el hilo de reserva sin ser el responsable', () => {
    expect(
      decideChatReply({ ...base, side: 'establishment', isOwner: true }),
    ).toEqual({
      readOnly: false,
      closeReason: null,
      canReply: true,
      deniedReason: null,
    });
  });

  it('el platform-admin responde el hilo de reserva', () => {
    expect(
      decideChatReply({
        ...base,
        side: 'establishment',
        isPlatformAdmin: true,
      }),
    ).toEqual({
      readOnly: false,
      closeReason: null,
      canReply: true,
      deniedReason: null,
    });
  });

  it('nadie responde con la sede suspendida', () => {
    expect(
      decideChatReply({
        ...base,
        kind: ChatThreadKind.general,
        bookingStatus: null,
        establishmentSuspended: true,
        side: 'establishment',
        isOwner: true,
      }),
    ).toEqual({
      readOnly: true,
      closeReason: 'establishment_suspended',
      canReply: false,
      deniedReason: 'readonly',
    });
  });
});
