import { INestApplication } from '@nestjs/common';
import {
  BookingNoticeKind,
  ChatNoticeChannel,
  EstablishmentNoticeKind,
  NotificationPushKind,
  NotificationPushStatus,
  PaymentMethod,
  SpaceStatus,
} from '@prisma/client';
import request from 'supertest';
import { wallClockToUtc } from '@/common/time/zoned-time';
import { NotificationOutboxService } from '@/modules/bookings/notification-outbox.service';
import { PrismaService } from '@/prisma/prisma.service';
import {
  addE2eStaff,
  assignE2ePlatformAdmin,
  closeUsersE2eApp,
  createE2eEstablishment,
  e2eApp,
  e2ePrisma,
  e2eServer,
  initUsersE2eApp,
  loginE2eUser,
  registerE2eUser,
  withE2eBearer,
  type EstablishmentBody,
  type TestUser,
} from './support/e2e-users-harness';

jest.setTimeout(120_000);

const TIMEZONE = 'America/Bogota';

interface ChatMessageBody {
  id: string;
  threadId: string;
  body: string;
  senderRole: 'client' | 'admin';
  author: { id: string; displayName: string | null; avatarUrl: string | null };
  createdAt: string;
  readAt: string | null;
}

interface ChatContextBody {
  bookingId: string;
  publicCode: string;
  space: { id: string; name: string };
  startsAt: string;
  endsAt: string;
  status: string;
  paymentMethod: string;
  paymentStatus: string | null;
  totalMinor: string;
  currency: string;
}

interface ChatThreadBody {
  id: string | null;
  kind: 'general' | 'booking';
  viewer: 'client' | 'admin';
  establishment: { id: string; name: string; timezone: string };
  client: { id: string; displayName: string | null; avatarUrl: string | null };
  status: 'open' | 'closed';
  readOnly: boolean;
  canReply: boolean;
  closeReason: string | null;
  unreadCount: number;
  lastMessage: ChatMessageBody | null;
  context: ChatContextBody | null;
  createdAt: string | null;
  updatedAt: string | null;
  messages: ChatMessageBody[];
}

interface ChatReadBody {
  threadId: string;
  readAt: string;
  unreadCount: number;
}

interface ShiftCloseBody {
  adjustmentsTotalMinor: string;
  totalMinor: string;
  reopenedAt: string | null;
  paymentTotals: Array<{
    paymentMethod: string;
    bookingsCount: number;
    totalMinor: string;
  }>;
  adjustments: Array<{
    paymentMethod: string;
    amountMinor: string;
    reason: string;
  }>;
}

interface ShiftBody {
  id: string;
  status: 'open' | 'closed';
  responsibleUserId: string;
  closes: ShiftCloseBody[];
}

interface DayCloseBody {
  id: string;
  date: string;
  bookingsCount: number;
  noShowCount: number;
  cancelledCount: number;
  totalMinor: string;
  shiftsCount: number;
  shiftsTotalMinor: string;
  shiftAdjustmentsMinor: string;
  openShiftsCount: number;
  currency: string;
  reopenedAt: string | null;
  spaceTotals: Array<{
    spaceId: string;
    bookingsCount: number;
    noShowCount: number;
    totalMinor: string;
  }>;
}

let app: INestApplication;
let prisma: PrismaService;
let outbox: NotificationOutboxService;

function server() {
  return e2eServer();
}

function bearer(builder: request.Test, token: string): request.Test {
  return withE2eBearer(builder, token);
}

function localDate(offsetDays: number): string {
  const instant = new Date(Date.now() + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant);
}

function slotAt(date: string, hour: number, duration = 60) {
  return {
    startsAt: wallClockToUtc(date, hour * 60, TIMEZONE).instant.toISOString(),
    endsAt: wallClockToUtc(date, hour * 60 + duration, TIMEZONE).instant.toISOString(),
  };
}

async function createSpace(
  establishmentId: string,
  slug: string,
  name: string,
): Promise<string> {
  const space = await prisma.space.create({
    data: {
      establishmentId,
      name,
      slug,
      sport: 'futbol',
      slotMinutes: 60,
      bufferMinutes: 0,
      status: SpaceStatus.active,
      operatingHours: {
        create: Array.from({ length: 7 }, (_, dayOfWeek) => ({
          dayOfWeek,
          opensAtMinutes: 8 * 60,
          closesAtMinutes: 22 * 60,
        })),
      },
      priceRules: {
        create: [
          {
            dayOfWeek: null,
            startsAtMinutes: 0,
            endsAtMinutes: 1440,
            amountMinor: 25_000n,
            currency: 'COP',
            priority: 0,
          },
        ],
      },
    },
    select: { id: true },
  });

  return space.id;
}

function openShift(
  token: string,
  establishmentId: string,
  body: {
    date: string;
    startTime: string;
    endTime: string;
    responsibleUserId: string;
  },
): request.Test {
  return bearer(
    request(server())
      .post(`/api/v1/establishments/${establishmentId}/shifts`)
      .send(body),
    token,
  );
}

function closeShift(
  token: string,
  establishmentId: string,
  shiftId: string,
  body: Record<string, unknown> = {},
): request.Test {
  return bearer(
    request(server())
      .post(`/api/v1/establishments/${establishmentId}/shifts/${shiftId}/close`)
      .send({ openingVersion: 2, withdrawalsTotalMinor: '0', cashSalesMinor: '25000', countedCashMinor: 0, ...body }),
    token,
  );
}

function reopenShift(
  token: string,
  establishmentId: string,
  shiftId: string,
  closeId: string,
): request.Test {
  return bearer(
    request(server())
      .post(`/api/v1/establishments/${establishmentId}/shifts/${shiftId}/reopen`)
      .send({ closeId }),
    token,
  );
}

function closeDay(
  token: string,
  establishmentId: string,
  date: string,
  overrideOpenShifts?: boolean,
): request.Test {
  return bearer(
    request(server())
      .post(`/api/v1/establishments/${establishmentId}/day-closes`)
      .send(
        overrideOpenShifts === undefined
          ? { date }
          : { date, overrideOpenShifts },
      ),
    token,
  );
}

function reopenDay(
  token: string,
  establishmentId: string,
  date: string,
): request.Test {
  return bearer(
    request(server())
      .post(
        `/api/v1/establishments/${establishmentId}/day-closes/${date}/reopen`,
      )
      .send({}),
    token,
  );
}

function createOwnBooking(
  token: string,
  spaceId: string,
  slot: { startsAt: string; endsAt: string },
): request.Test {
  return bearer(
    request(server())
      .post('/api/v1/bookings')
      .send({ spaceId, paymentMethod: PaymentMethod.cash, ...slot }),
    token,
  );
}

function cancelOwnBooking(token: string, bookingId: string): request.Test {
  return bearer(
    request(server()).post(`/api/v1/me/bookings/${bookingId}/cancel`).send({}),
    token,
  );
}

function clientBookingChat(token: string, bookingId: string): request.Test {
  return bearer(
    request(server()).get(`/api/v1/me/bookings/${bookingId}/chat`),
    token,
  );
}

function clientBookingSend(
  token: string,
  bookingId: string,
  body: string,
): request.Test {
  return bearer(
    request(server())
      .post(`/api/v1/me/bookings/${bookingId}/chat/messages`)
      .send({ body }),
    token,
  );
}

function clientBookingRead(
  token: string,
  bookingId: string,
  lastMessageId: string,
): request.Test {
  return bearer(
    request(server())
      .post(`/api/v1/me/bookings/${bookingId}/chat/read`)
      .send({ lastMessageId }),
    token,
  );
}

function generalThread(
  token: string,
  establishmentId: string,
): request.Test {
  return bearer(
    request(server()).get(
      `/api/v1/establishments/${establishmentId}/chat/thread`,
    ),
    token,
  );
}

function generalSend(
  token: string,
  establishmentId: string,
  body: string,
): request.Test {
  return bearer(
    request(server())
      .post(`/api/v1/establishments/${establishmentId}/chat/thread/messages`)
      .send({ body }),
    token,
  );
}

function generalRead(
  token: string,
  establishmentId: string,
  lastMessageId: string,
): request.Test {
  return bearer(
    request(server())
      .post(`/api/v1/establishments/${establishmentId}/chat/thread/read`)
      .send({ lastMessageId }),
    token,
  );
}

function adminInbox(
  token: string,
  establishmentId: string,
  filter: 'pending' | 'all' = 'pending',
): request.Test {
  return bearer(
    request(server())
      .get(`/api/v1/establishments/${establishmentId}/chat/threads`)
      .query({ filter, limit: 50 }),
    token,
  );
}

function adminReply(
  token: string,
  establishmentId: string,
  threadId: string,
  body: string,
): request.Test {
  return bearer(
    request(server())
      .post(
        `/api/v1/establishments/${establishmentId}/chat/threads/${threadId}/messages`,
      )
      .send({ body }),
    token,
  );
}

function establishmentBookingChat(
  token: string,
  establishmentId: string,
  bookingId: string,
): request.Test {
  return bearer(
    request(server()).get(
      `/api/v1/establishments/${establishmentId}/bookings/${bookingId}/chat`,
    ),
    token,
  );
}

function establishmentBookingSend(
  token: string,
  establishmentId: string,
  bookingId: string,
  body: string,
): request.Test {
  return bearer(
    request(server())
      .post(
        `/api/v1/establishments/${establishmentId}/bookings/${bookingId}/chat/messages`,
      )
      .send({ body }),
    token,
  );
}

/**
 * Contrato del consumidor `cliente-cu-servicios` (`src/api/chat.ts`):
 * el portal normaliza estas claves y descarta cualquier otra. Si la API deja
 * de enviarlas, la pantalla de chat no pinta aunque el endpoint responda 200.
 */
function expectClientThreadContract(
  thread: ChatThreadBody,
  options: { detail?: boolean } = {},
): void {
  expect(['client', 'admin']).toContain(thread.viewer);
  expect(thread.establishment).toEqual({
    id: expect.any(String),
    name: expect.any(String),
    timezone: TIMEZONE,
  });
  expect(thread.client.id).toEqual(expect.any(String));
  expect(thread.client).toHaveProperty('displayName');
  expect(thread.client).toHaveProperty('avatarUrl');
  expect(['open', 'closed']).toContain(thread.status);
  expect(typeof thread.readOnly).toBe('boolean');
  expect(thread.readOnly).toBe(thread.status === 'closed');
  expect(typeof thread.unreadCount).toBe('number');
  expect(thread.unreadCount).toBeGreaterThanOrEqual(0);
  // La bandeja devuelve resúmenes (sin `messages`); el detalle sí los trae.
  if (options.detail !== false) {
    expect(Array.isArray(thread.messages)).toBe(true);
  }
  expect(thread.createdAt === null || typeof thread.createdAt === 'string').toBe(
    true,
  );

  if (thread.lastMessage) {
    expect(thread.lastMessage).toMatchObject({
      id: expect.any(String),
      body: expect.any(String),
      senderRole: expect.any(String),
      createdAt: expect.any(String),
    });
  }

  if (thread.context) {
    expect(thread.context).toMatchObject({
      bookingId: expect.any(String),
      publicCode: expect.any(String),
      space: { id: expect.any(String), name: expect.any(String) },
      startsAt: expect.any(String),
      endsAt: expect.any(String),
      status: expect.any(String),
      paymentMethod: expect.any(String),
      totalMinor: expect.any(String),
      currency: expect.any(String),
    });
  }
}

describe('Chat cliente ↔ sede y avisos de cierre/cancelación (e2e)', () => {
  let admin: TestUser;
  let owner1: TestUser;
  let owner2: TestUser;
  let staff1: TestUser;
  let staff2: TestUser;
  let playerA: TestUser;
  let playerB: TestUser;
  let e1: EstablishmentBody;
  let spaceId: string;

  const dayShift = localDate(3);
  const dayOpenShift = localDate(4);
  const dayCancelled = localDate(6);

  let shiftId: string;
  let activeBookingId: string;
  let cancelledBookingId: string;
  let bookingThreadId: string;
  let generalThreadId: string;
  let dayCloseId: string;
  const bookingMessageIds: string[] = [];
  let generalLastMessageId: string;

  beforeAll(async () => {
    await initUsersE2eApp({ truncateUsers: true });
    prisma = e2ePrisma();
    app = e2eApp();
    outbox = app.get(NotificationOutboxService);

    admin = await registerE2eUser('chat-admin');
    await assignE2ePlatformAdmin(admin.userId);
    // Los permisos viajan en el token: hay que reemitirlo tras el grant.
    admin = { ...admin, token: (await loginE2eUser(admin.email)).token };

    owner1 = await registerE2eUser('chat-owner-1');
    owner2 = await registerE2eUser('chat-owner-2');
    staff1 = await registerE2eUser('chat-staff-1');
    staff2 = await registerE2eUser('chat-staff-2');
    playerA = await registerE2eUser('chat-player-a');
    playerB = await registerE2eUser('chat-player-b');

    e1 = await createE2eEstablishment(admin.token, 'chat-norte', owner1.userId);
    const foreign = await createE2eEstablishment(
      admin.token,
      'chat-sur',
      owner2.userId,
    );

    await addE2eStaff(owner1.token, e1.id, staff1.userId);
    await addE2eStaff(owner1.token, e1.id, staff2.userId);
    await addE2eStaff(owner2.token, foreign.id, staff1.userId);

    spaceId = await createSpace(e1.id, `chat-s1-${Date.now()}`, 'Cancha 1');

    // Dispositivo del responsable: el push de avisos se encola `pending` y el
    // transporte simulado lo marca `sent`; sin dispositivo queda
    // `skipped_no_device` (staff2).
    await prisma.notificationDevice.createMany({
      data: [
        {
          userId: staff1.userId,
          token: `e2e-chat-device-${Date.now()}`,
          platform: 'android',
          lastSeenAt: new Date(),
        },
        {
          userId: owner1.userId,
          token: `e2e-chat-owner-device-${Date.now()}`,
          platform: 'ios',
          lastSeenAt: new Date(),
        },
      ],
    });

    const shift = await openShift(owner1.token, e1.id, {
      date: dayShift,
      startTime: '10:00',
      endTime: '14:00',
      responsibleUserId: staff1.userId,
    }).expect(201);
    shiftId = (shift.body as ShiftBody).id;

    const booking = await createOwnBooking(
      playerA.token,
      spaceId,
      slotAt(dayShift, 10),
    ).expect(201);
    activeBookingId = booking.body.id as string;
  });

  afterAll(async () => {
    await closeUsersE2eApp();
  });

  it('la reserva dentro del turno hereda el responsable congelado', async () => {
    const stored = await prisma.booking.findUniqueOrThrow({
      where: { id: activeBookingId },
      select: { responsibleAdminId: true, status: true },
    });

    expect(stored.responsibleAdminId).toBe(staff1.userId);
    expect(stored.status).toBe('confirmed');
  });

  it('el hilo de la reserva nace vacío, se crea una sola vez y respeta el contrato del portal', async () => {
    const empty = await clientBookingChat(playerA.token, activeBookingId).expect(
      200,
    );
    const emptyBody = empty.body as ChatThreadBody;

    expect(emptyBody).toMatchObject({
      id: null,
      kind: 'booking',
      viewer: 'client',
      status: 'open',
      readOnly: false,
      canReply: true,
      unreadCount: 0,
      messages: [],
    });
    expect(emptyBody.context).toMatchObject({
      bookingId: activeBookingId,
      space: { id: spaceId, name: 'Cancha 1' },
      status: 'confirmed',
      paymentMethod: 'cash',
      paymentStatus: 'pending',
      totalMinor: '25000',
      currency: 'COP',
    });
    expectClientThreadContract(emptyBody);

    // Un GET nunca crea el hilo.
    expect(
      await prisma.chatThread.count({
        where: { bookingId: activeBookingId },
      }),
    ).toBe(0);

    const first = await clientBookingSend(
      playerA.token,
      activeBookingId,
      '  Hola, necesito cambiar la hora  ',
    ).expect(201);
    const firstBody = first.body as ChatMessageBody;
    bookingMessageIds.push(firstBody.id);
    bookingThreadId = firstBody.threadId;

    expect(firstBody).toMatchObject({
      threadId: bookingThreadId,
      body: 'Hola, necesito cambiar la hora',
      senderRole: 'client',
      readAt: null,
      author: { id: playerA.userId },
    });

    const second = await clientBookingSend(
      playerA.token,
      activeBookingId,
      '¿Es posible a las 11?',
    ).expect(201);
    bookingMessageIds.push((second.body as ChatMessageBody).id);
    expect((second.body as ChatMessageBody).threadId).toBe(bookingThreadId);

    const thread = await clientBookingChat(playerA.token, activeBookingId).expect(
      200,
    );
    const body = thread.body as ChatThreadBody;

    expect(body.id).toBe(bookingThreadId);
    expect(body.messages).toHaveLength(2);
    expect(body.messages.map((message) => message.senderRole)).toEqual([
      'client',
      'client',
    ]);
    expect(
      body.messages.every((message) => message.threadId === bookingThreadId),
    ).toBe(true);
    const timestamps = body.messages.map((message) => message.createdAt);
    expect([...timestamps].sort()).toEqual(timestamps);
    expectClientThreadContract(body);

    // Idempotencia de hilo: dos envíos y dos GET dejan un único hilo.
    expect(
      await prisma.chatThread.count({
        where: { bookingId: activeBookingId },
      }),
    ).toBe(1);
    expect(
      await prisma.chatMessage.count({ where: { threadId: bookingThreadId } }),
    ).toBe(2);
  });

  it('avisa solo al responsable de turno, in-app y por push, con enlace al hilo', async () => {
    const notices = await prisma.chatMessageNotice.findMany({
      where: { messageId: { in: bookingMessageIds } },
      orderBy: [{ channel: 'asc' }],
    });

    expect(notices).toHaveLength(4);
    expect([...new Set(notices.map((notice) => notice.recipientUserId))]).toEqual(
      [staff1.userId],
    );
    expect(
      [...new Set(notices.map((notice) => notice.channel))].sort(),
    ).toEqual([ChatNoticeChannel.in_app, ChatNoticeChannel.push]);
    for (const notice of notices) {
      expect(notice).toMatchObject({
        establishmentId: e1.id,
        link: `/chat/${bookingThreadId}`,
        status: 'delivered',
      });
    }

    // Ni el dueño ni el otro miembro reciben el hilo de una reserva que no
    // pueden responder.
    expect(
      notices.some(
        (notice) =>
          notice.recipientUserId === owner1.userId ||
          notice.recipientUserId === staff2.userId,
      ),
    ).toBe(false);
  });

  it('el dueño y el responsable responden; el staff no responsable y otra sede no', async () => {
    const ownerReply = await adminReply(
      owner1.token,
      e1.id,
      bookingThreadId,
      'Claro, te la muevo a las 11.',
    ).expect(201);
    expect((ownerReply.body as ChatMessageBody).senderRole).toBe('admin');

    const responsibleView = await establishmentBookingChat(
      staff1.token,
      e1.id,
      activeBookingId,
    ).expect(200);
    expect((responsibleView.body as ChatThreadBody).canReply).toBe(true);

    const responsibleReply = await establishmentBookingSend(
      staff1.token,
      e1.id,
      activeBookingId,
      'Confirmado, cancha reservada a las 11.',
    ).expect(201);
    expect((responsibleReply.body as ChatMessageBody).senderRole).toBe('admin');

    const otherStaffView = await establishmentBookingChat(
      staff2.token,
      e1.id,
      activeBookingId,
    ).expect(200);
    expect((otherStaffView.body as ChatThreadBody).canReply).toBe(false);

    const otherStaffReply = await establishmentBookingSend(
      staff2.token,
      e1.id,
      activeBookingId,
      'Yo también contesto.',
    ).expect(403);
    expect(otherStaffReply.body.code).toBe('CHAT_SEND_FORBIDDEN');

    // Dueño de otra sede: el TenantGuard corta antes del servicio.
    const foreignOwner = await establishmentBookingChat(
      owner2.token,
      e1.id,
      activeBookingId,
    ).expect(403);
    expect(foreignOwner.body.code).toBe('TENANT_FORBIDDEN');

    const foreignPlayerView = await clientBookingChat(
      playerB.token,
      activeBookingId,
    ).expect(404);
    expect(foreignPlayerView.body.code).toBe('CHAT_BOOKING_NOT_FOUND');

    const foreignPlayerSend = await clientBookingSend(
      playerB.token,
      activeBookingId,
      'No es mía.',
    ).expect(404);
    expect(foreignPlayerSend.body.code).toBe('CHAT_BOOKING_NOT_FOUND');
  });

  it('la lectura del cliente es idempotente y no reescribe el recibo', async () => {
    const before = await clientBookingChat(
      playerA.token,
      activeBookingId,
    ).expect(200);
    const beforeBody = before.body as ChatThreadBody;
    expect(beforeBody.unreadCount).toBe(2);
    const adminMessages = beforeBody.messages.filter(
      (message) => message.senderRole === 'admin',
    );
    expect(adminMessages).toHaveLength(2);
    expect(adminMessages.every((message) => message.readAt === null)).toBe(true);

    const lastMessageId = adminMessages[adminMessages.length - 1].id;
    const first = await clientBookingRead(
      playerA.token,
      activeBookingId,
      lastMessageId,
    ).expect(200);
    const firstBody = first.body as ChatReadBody;

    expect(firstBody.threadId).toBe(bookingThreadId);
    expect(firstBody.unreadCount).toBe(0);
    expect(typeof firstBody.readAt).toBe('string');

    const repeated = await clientBookingRead(
      playerA.token,
      activeBookingId,
      lastMessageId,
    ).expect(200);
    expect((repeated.body as ChatReadBody).unreadCount).toBe(0);

    const after = await clientBookingChat(playerA.token, activeBookingId).expect(
      200,
    );
    const afterBody = after.body as ChatThreadBody;
    expect(afterBody.unreadCount).toBe(0);
    for (const message of afterBody.messages) {
      if (message.senderRole === 'admin') {
        expect(message.readAt).toBe(firstBody.readAt);
      } else {
        expect(message.readAt).toBeNull();
      }
    }
  });

  it('el hilo general es único por cliente y sede y lo responde cualquier miembro', async () => {
    const empty = await generalThread(playerA.token, e1.id).expect(200);
    const emptyBody = empty.body as ChatThreadBody;
    expect(emptyBody).toMatchObject({
      id: null,
      kind: 'general',
      viewer: 'client',
      canReply: true,
      unreadCount: 0,
      messages: [],
    });
    expect(emptyBody.context?.bookingId).toBe(activeBookingId);
    expectClientThreadContract(emptyBody);

    const first = await generalSend(
      playerA.token,
      e1.id,
      'Hola, una consulta general.',
    ).expect(201);
    generalThreadId = (first.body as ChatMessageBody).threadId;

    const second = await generalSend(
      playerA.token,
      e1.id,
      'Sobre el estacionamiento.',
    ).expect(201);
    expect((second.body as ChatMessageBody).threadId).toBe(generalThreadId);

    expect(
      await prisma.chatThread.count({
        where: { establishmentId: e1.id, playerId: playerA.userId, kind: 'general' },
      }),
    ).toBe(1);

    // Contrato de bandeja del portal: sobre `{ items }`, no un array suelto.
    const inbox = await adminInbox(staff2.token, e1.id, 'pending').expect(200);
    const inboxItems = (inbox.body as { items: ChatThreadBody[] }).items;
    expect(Array.isArray(inboxItems)).toBe(true);
    const generalRow = inboxItems.find(
      (item) => item.id === generalThreadId,
    ) as ChatThreadBody;
    expect(generalRow).toBeDefined();
    expect(generalRow.unreadCount).toBe(2);
    expectClientThreadContract(generalRow, { detail: false });

    // En el hilo general responde cualquier miembro activo.
    const reply = await adminReply(
      staff2.token,
      e1.id,
      generalThreadId,
      'Sí, hay parqueadero.',
    ).expect(201);
    expect((reply.body as ChatMessageBody).senderRole).toBe('admin');
    generalLastMessageId = (reply.body as ChatMessageBody).id;

    const afterReply = await adminInbox(staff2.token, e1.id, 'pending').expect(
      200,
    );
    expect(
      (afterReply.body as { items: ChatThreadBody[] }).items.some(
        (item) => item.id === generalThreadId,
      ),
    ).toBe(false);

    const playerView = await generalThread(playerA.token, e1.id).expect(200);
    const playerViewBody = playerView.body as ChatThreadBody;
    expect(playerViewBody.unreadCount).toBe(1);
    expect(playerViewBody.messages).toHaveLength(3);

    const read = await generalRead(
      playerA.token,
      e1.id,
      generalLastMessageId,
    ).expect(200);
    expect((read.body as ChatReadBody).unreadCount).toBe(0);

    // Un id de mensaje de otro hilo no marca nada en este.
    const crossThread = await generalRead(
      playerA.token,
      e1.id,
      bookingMessageIds[0],
    ).expect(404);
    expect(crossThread.body.code).toBe('CHAT_MESSAGE_NOT_FOUND');

    const foreignInbox = await adminInbox(owner2.token, e1.id).expect(403);
    expect(foreignInbox.body.code).toBe('TENANT_FORBIDDEN');

    // Coherencia con el snapshot de permisos que consume el portal.
    const playerPermissions = await bearer(
      request(server()).get(
        `/api/v1/auth/me/permissions?establishmentId=${e1.id}`,
      ),
      playerA.token,
    ).expect(200);
    expect(playerPermissions.body.permissions['chat:read']).toBe('own');
    expect(playerPermissions.body.permissions['chat:send']).toBe('own');

    const ownerPermissions = await bearer(
      request(server()).get(
        `/api/v1/auth/me/permissions?establishmentId=${e1.id}`,
      ),
      owner1.token,
    ).expect(200);
    expect(ownerPermissions.body.permissions['chat:read']).toBe('establishment');
    expect(ownerPermissions.body.permissions['chat:send']).toBe('establishment');
  });

  it('una reserva cancelada deja el hilo en solo lectura sin perder historial', async () => {
    const booking = await createOwnBooking(
      playerA.token,
      spaceId,
      slotAt(dayCancelled, 10),
    ).expect(201);
    cancelledBookingId = booking.body.id as string;

    const message = await clientBookingSend(
      playerA.token,
      cancelledBookingId,
      'Voy a cancelar, gracias.',
    ).expect(201);
    const cancelledThreadId = (message.body as ChatMessageBody).threadId;

    await cancelOwnBooking(playerA.token, cancelledBookingId).expect(200);

    const closed = await clientBookingChat(
      playerA.token,
      cancelledBookingId,
    ).expect(200);
    const closedBody = closed.body as ChatThreadBody;
    expect(closedBody).toMatchObject({
      id: cancelledThreadId,
      status: 'closed',
      readOnly: true,
      canReply: false,
      closeReason: 'booking_closed',
    });
    expect(closedBody.messages).toHaveLength(1);
    expectClientThreadContract(closedBody);

    const clientSend = await clientBookingSend(
      playerA.token,
      cancelledBookingId,
      '¿Hola?',
    ).expect(409);
    expect(clientSend.body.code).toBe('CHAT_THREAD_READ_ONLY');

    const staffSend = await establishmentBookingSend(
      owner1.token,
      e1.id,
      cancelledBookingId,
      'Te respondo igual.',
    ).expect(409);
    expect(staffSend.body.code).toBe('CHAT_THREAD_READ_ONLY');

    // Marcar leído sigue permitido en un hilo cerrado.
    await clientBookingRead(
      playerA.token,
      cancelledBookingId,
      (message.body as ChatMessageBody).id,
    ).expect(200);
  });

  it('el cierre de turno congela el ajuste y la reapertura conserva la foto', async () => {
    const closed = await closeShift(owner1.token, e1.id, shiftId, {
      adjustments: [
        { paymentMethod: 'cash', amountMinor: -5000, reason: 'faltante de caja' },
      ],
    }).expect(200);
    const closedBody = closed.body as ShiftBody;

    expect(closedBody.status).toBe('closed');
    expect(closedBody.closes).toHaveLength(1);
    expect(closedBody.closes[0]).toMatchObject({
      totalMinor: '25000',
      adjustmentsTotalMinor: '-5000',
      reopenedAt: null,
      paymentTotals: [
        { paymentMethod: 'cash', bookingsCount: 1, totalMinor: '25000' },
      ],
      adjustments: [
        { paymentMethod: 'cash', amountMinor: '-5000', reason: 'faltante de caja' },
      ],
    });

    const again = await closeShift(owner1.token, e1.id, shiftId).expect(409);
    expect(again.body.code).toBe('SHIFT_ALREADY_CLOSED');

    const reopened = await reopenShift(owner1.token, e1.id, shiftId, closed.body.closes[0].id as string).expect(200);
    const reopenedBody = reopened.body as ShiftBody;
    expect(reopenedBody.status).toBe('open');
    expect(reopenedBody.closes[0].reopenedAt).not.toBeNull();

    const secondClose = await closeShift(owner1.token, e1.id, shiftId, {
      openingVersion: reopened.body.openingVersion,
      adjustments: [
        { paymentMethod: 'cash', amountMinor: 2000, reason: 'sobrante de caja' },
      ],
    }).expect(200);
    const secondBody = secondClose.body as ShiftBody;

    expect(secondBody.status).toBe('closed');
    expect(secondBody.closes).toHaveLength(2);
    expect(secondBody.closes[0]).toMatchObject({
      adjustmentsTotalMinor: '2000',
      reopenedAt: null,
    });
    expect(secondBody.closes[1]).toMatchObject({
      adjustmentsTotalMinor: '-5000',
    });
    expect(secondBody.closes[1].reopenedAt).not.toBeNull();
  });

  it('el cierre diario congela el snapshot de reservas y turnos (kqka)', async () => {
    const closed = await closeDay(owner1.token, e1.id, dayShift).expect(201);
    const body = closed.body as DayCloseBody;
    dayCloseId = body.id;

    expect(body).toMatchObject({
      date: dayShift,
      bookingsCount: 1,
      noShowCount: 0,
      cancelledCount: 0,
      totalMinor: '25000',
      shiftsCount: 1,
      shiftsTotalMinor: '25000',
      shiftAdjustmentsMinor: '2000',
      openShiftsCount: 0,
      currency: 'COP',
      reopenedAt: null,
    });
    expect(body.spaceTotals).toEqual([
      {
        spaceId,
        bookingsCount: 1,
        noShowCount: 0,
        totalMinor: '25000',
      },
    ]);
  });

  it('el aviso de cierre llega in-app solo al dueño con enlace y snapshot (kqkb)', async () => {
    const url = `/establecimientos/${e1.id}/cierres/${dayShift}`;
    const notices = await prisma.establishmentNotice.findMany({
      where: { establishmentId: e1.id, dedupeKey: `day_close:${dayCloseId}` },
    });

    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      kind: EstablishmentNoticeKind.day_closed,
      recipientUserId: owner1.userId,
      recipientRole: 'owner',
      url,
      readAt: null,
    });

    const payload = notices[0].payload as Record<string, unknown>;
    expect(payload).toMatchObject({
      event: 'cierre.dia_cerrado',
      dayCloseId,
      establishmentId: e1.id,
      date: dayShift,
      bookingsCount: 1,
      noShowCount: 0,
      cancelledCount: 0,
      totalMinor: '25000',
      currency: 'COP',
      url,
      spaceTotals: [
        {
          spaceId,
          bookingsCount: 1,
          noShowCount: 0,
          totalMinor: '25000',
        },
      ],
    });

    const pushes = await prisma.notificationPush.findMany({
      where: {
        establishmentId: e1.id,
        kind: NotificationPushKind.day_closed,
      },
    });
    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toMatchObject({
      dedupeKey: `day_close:${dayCloseId}:${owner1.userId}`,
      recipientUserId: owner1.userId,
      status: NotificationPushStatus.pending,
      attempts: 0,
    });
    const pushPayload = pushes[0].payload as {
      data: { url: string; event: string };
    };
    expect(pushPayload.data).toMatchObject({
      event: 'cierre.dia_cerrado',
      url,
    });

    // Transporte push simulado: el conector marca `sent` con dispositivo.
    await outbox.dispatchPending(new Date());
    const sent = await prisma.notificationPush.findUniqueOrThrow({
      where: { dedupeKey: `day_close:${dayCloseId}:${owner1.userId}` },
      select: { status: true, sentAt: true },
    });
    expect(sent.status).toBe(NotificationPushStatus.sent);
    expect(sent.sentAt).not.toBeNull();
  });

  it('recalcular el día reabierto no reemite el aviso de cierre (kqkd)', async () => {
    const reopened = await reopenDay(owner1.token, e1.id, dayShift).expect(200);
    expect((reopened.body as DayCloseBody).reopenedAt).not.toBeNull();

    const recomputed = await closeDay(owner1.token, e1.id, dayShift).expect(200);
    const recomputedBody = recomputed.body as DayCloseBody;

    expect(recomputedBody.id).toBe(dayCloseId);
    expect(recomputedBody.reopenedAt).toBeNull();
    expect(recomputedBody).toMatchObject({
      bookingsCount: 1,
      totalMinor: '25000',
      shiftsCount: 1,
      shiftsTotalMinor: '25000',
      shiftAdjustmentsMinor: '2000',
    });

    expect(
      await prisma.establishmentNotice.count({
        where: { establishmentId: e1.id, dedupeKey: `day_close:${dayCloseId}` },
      }),
    ).toBe(1);
    expect(
      await prisma.notificationPush.count({
        where: {
          establishmentId: e1.id,
          dedupeKey: `day_close:${dayCloseId}:${owner1.userId}`,
        },
      }),
    ).toBe(1);
  });

  it('el cierre con turnos abiertos exige el override del dueño', async () => {
    const open = await openShift(owner1.token, e1.id, {
      date: dayOpenShift,
      startTime: '15:00',
      endTime: '18:00',
      responsibleUserId: staff2.userId,
    }).expect(201);
    expect((open.body as ShiftBody).status).toBe('open');

    const blocked = await closeDay(staff1.token, e1.id, dayOpenShift).expect(409);
    expect(blocked.body.code).toBe('DAY_HAS_OPEN_SHIFTS');

    const forbidden = await closeDay(
      staff1.token,
      e1.id,
      dayOpenShift,
      true,
    ).expect(403);
    expect(forbidden.body.code).toBe('SHIFT_OVERRIDE_FORBIDDEN');

    const closed = await closeDay(
      owner1.token,
      e1.id,
      dayOpenShift,
      true,
    ).expect(201);
    const body = closed.body as DayCloseBody;

    expect(body).toMatchObject({
      date: dayOpenShift,
      bookingsCount: 0,
      totalMinor: '0',
      shiftsCount: 0,
      shiftsTotalMinor: '0',
      openShiftsCount: 1,
    });

    const notices = await prisma.establishmentNotice.findMany({
      where: {
        establishmentId: e1.id,
        dedupeKey: `day_close:${body.id}`,
      },
    });
    expect(notices).toHaveLength(1);
    expect(notices[0].recipientUserId).toBe(owner1.userId);
  });

  it('cancelar entrega el aviso in-app y encola el push simulado (jmbq, jmbr)', async () => {
    const notices = await prisma.bookingNotice.findMany({
      where: { bookingId: cancelledBookingId },
      include: { deliveries: true },
      orderBy: { kind: 'asc' },
    });

    expect(notices.map((notice) => notice.kind).sort()).toEqual([
      BookingNoticeKind.cancelled,
      BookingNoticeKind.created,
    ]);

    const cancelled = notices.find(
      (notice) => notice.kind === BookingNoticeKind.cancelled,
    );
    const created = notices.find(
      (notice) => notice.kind === BookingNoticeKind.created,
    );
    expect(cancelled).toBeDefined();
    expect(created).toBeDefined();

    // Entrega in-app: un recibo por administrador de sede, nunca al dueño ni
    // al cliente.
    expect(
      cancelled?.deliveries.map((delivery) => delivery.recipientUserId).sort(),
    ).toEqual([staff1.userId, staff2.userId].sort());
    expect(
      cancelled?.deliveries.every(
        (delivery) =>
          delivery.recipientRole === 'staff' &&
          delivery.status === 'delivered',
      ),
    ).toBe(true);

    // El aviso persistente se consulta por HTTP y es el mismo para ambos.
    for (const staff of [staff1, staff2]) {
      const inbox = await bearer(
        request(server())
          .get(`/api/v1/establishments/${e1.id}/booking-notices`)
          .query({ unread: true, limit: 50 }),
        staff.token,
      ).expect(200);
      const rows = inbox.body as Array<{
        id: string;
        kind: string;
        url: string;
        recipient: { role: string; status: string; readAt: string | null };
      }>;
      const row = rows.find((item) => item.id === cancelled?.id);
      expect(row).toMatchObject({
        kind: 'cancelled',
        url: `/reservas/${cancelledBookingId}`,
        recipient: { role: 'staff', status: 'delivered', readAt: null },
      });
    }

    const ownerInbox = await bearer(
      request(server())
        .get(`/api/v1/establishments/${e1.id}/booking-notices`)
        .query({ limit: 50 }),
      owner1.token,
    ).expect(200);
    expect(
      (ownerInbox.body as Array<{ id: string }>).some(
        (item) => item.id === cancelled?.id,
      ),
    ).toBe(false);

    // Push persistente: mismo contenido que la creación salvo el evento.
    const pushes = await prisma.notificationPush.findMany({
      where: {
        establishmentId: e1.id,
        kind: NotificationPushKind.booking_notice,
        dedupeKey: { startsWith: `booking_notice:${cancelledBookingId}:` },
      },
    });
    const cancelledPushes = pushes.filter((push) =>
      push.dedupeKey.includes(':cancelled:'),
    );
    const createdPushes = pushes.filter((push) =>
      push.dedupeKey.includes(':created:'),
    );
    expect(cancelledPushes).toHaveLength(2);
    expect(createdPushes).toHaveLength(2);

    const cancelledData = {
      ...((cancelledPushes[0].payload as { data: Record<string, unknown> }).data),
    };
    const createdData = {
      ...((createdPushes[0].payload as { data: Record<string, unknown> }).data),
    };
    expect(cancelledData.event).toBe('reserva.cancelada');
    expect(createdData.event).toBe('reserva.creada');
    delete cancelledData.event;
    delete createdData.event;
    expect(cancelledData).toEqual(createdData);
    expect(cancelledData.url).toBe(`/reservas/${cancelledBookingId}`);

    // El responsable tiene dispositivo: el transporte simulado marca `sent`.
    const staff1Push = cancelledPushes.find(
      (push) => push.recipientUserId === staff1.userId,
    );
    const staff2Push = cancelledPushes.find(
      (push) => push.recipientUserId === staff2.userId,
    );

    await outbox.dispatchPending(new Date());
    const delivered = await prisma.notificationPush.findMany({
      where: { id: { in: [staff1Push!.id, staff2Push!.id] } },
      select: { id: true, status: true, sentAt: true },
    });
    const byId = new Map(delivered.map((row) => [row.id, row]));

    expect(byId.get(staff1Push!.id)?.status).toBe(
      NotificationPushStatus.sent,
    );
    expect(byId.get(staff1Push!.id)?.sentAt).not.toBeNull();
    expect(byId.get(staff2Push!.id)?.status).toBe(
      NotificationPushStatus.skipped_no_device,
    );
    expect(byId.get(staff2Push!.id)?.sentAt).toBeNull();
  });
});
