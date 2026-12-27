import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  BookingStatus,
  EstablishmentStatus,
  GroupScope,
  MembershipStatus,
  PaymentMethod,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import request from 'supertest';
import { sign } from 'jsonwebtoken';
import { AppModule } from '@/app.module';
import { configureApp } from '@/app.setup';
import { AppConfigService } from '@/config/app-config.service';
import {
  AUTHORIZATION_SERVICE,
  PLAN_KIND,
  type AuthorizationService,
  type QueryPlan,
} from '@/common/authz/authorization.types';
import { provisionEstablishmentGroups } from '@/common/authz/establishment-groups';
import { PrismaService } from '@/prisma/prisma.service';

jest.setTimeout(90_000);

/**
 * Créditos (cuentas por cobrar) por HTTP.
 *
 * Cubre lo que el unitario no puede probar: la transacción real con
 * `SELECT ... FOR UPDATE` bajo dos abonos simultáneos, el aislamiento por sede
 * del `TenantGuard`, la autorización por permiso del catálogo y el XLSX que
 * descarga el navegador (ZIP + hoja con los textos neutralizados).
 */

const ORIGIN = 'http://localhost:5173';
const TIMEZONE = 'America/Bogota';
const BOOKING_TOTAL_MINOR = 100_000n;

interface FixtureUser {
  id: string;
  token: string;
}

function scopedPdp(): AuthorizationService {
  return {
    async can(principal, resourceKind, action, resource): Promise<boolean> {
      const scope = principal.permissions[`${resourceKind}:${action}`];
      if (!scope) return false;
      if (scope === 'platform') return true;
      if (scope === 'establishment') {
        return (
          typeof principal.establishmentId === 'string' &&
          resource?.establishmentId === principal.establishmentId
        );
      }
      if (scope === 'own') {
        return resource?.playerId === principal.userId;
      }
      return false;
    },
    async plan(principal, resourceKind, action): Promise<QueryPlan> {
      const scope = principal.permissions[`${resourceKind}:${action}`];
      if (!scope) return { kind: PLAN_KIND.ALWAYS_DENIED };
      if (scope === 'platform') return { kind: PLAN_KIND.ALWAYS_ALLOWED };
      if (scope === 'establishment') {
        return {
          kind: PLAN_KIND.CONDITIONAL,
          condition: {
            expression: {
              operator: 'eq',
              operands: [
                { value: principal.establishmentId ?? null },
                { variable: 'request.resource.attr.establishmentId' },
              ],
            },
          },
        };
      }
      return {
        kind: PLAN_KIND.CONDITIONAL,
        condition: {
          expression: {
            operator: 'eq',
            operands: [
              { value: principal.userId },
              { variable: 'request.resource.attr.playerId' },
            ],
          },
        },
      };
    },
  };
}

let app: INestApplication;
let prisma: PrismaService;
let e1: string;
let e2: string;
let spaceE1: string;

const users: Partial<
  Record<'staffE1' | 'ownerE1' | 'ownerE2' | 'player' | 'limitedE1', FixtureUser>
> = {};
/** Una reserva cobrable por caso, sin crédito todavía. */
const bookings: string[] = [];
let bookingE2: string;
let playerNationalId: string;

function server() {
  return app.getHttpServer();
}

function tokenFor(
  userId: string,
  extraClaims: Record<string, unknown> = {},
): string {
  return sign(
    { sub: userId, sid: randomUUID(), typ: 'access', ...extraClaims },
    process.env.JWT_ACCESS_SECRET as string,
    {
      algorithm: 'HS256',
      issuer: process.env.JWT_ISSUER,
      audience: process.env.JWT_AUDIENCE,
      expiresIn: 900,
      jwtid: randomUUID(),
    },
  );
}

function auth(requestBuilder: request.Test, who: FixtureUser): request.Test {
  return requestBuilder
    .set('Authorization', `Bearer ${who.token}`)
    .set('Origin', ORIGIN);
}

/** Lee las entradas del ZIP de un XLSX sin dependencias externas. */
function unzipEntries(buffer: Buffer): Map<string, string> {
  const entries = new Map<string, string>();
  let offset = 0;

  while (offset + 30 <= buffer.length && buffer.readUInt32LE(offset) === 0x04034b50) {
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const nameLength = buffer.readUInt16LE(offset + 26);
    const extraLength = buffer.readUInt16LE(offset + 28);

    const name = buffer
      .subarray(offset + 30, offset + 30 + nameLength)
      .toString('utf8');
    const dataStart = offset + 30 + nameLength + extraLength;
    const data = buffer.subarray(dataStart, dataStart + compressedSize);

    entries.set(name, inflateRawSync(data).toString('utf8'));
    offset = dataStart + compressedSize;
  }

  return entries;
}

describe('Créditos HTTP (cuentas por cobrar, concurrencia y XLSX)', () => {
  beforeAll(async () => {
    const builder = Test.createTestingModule({ imports: [AppModule] });
    if (process.env.E2E_REAL_CERBOS !== '1') {
      builder.overrideProvider(AUTHORIZATION_SERVICE).useValue(scopedPdp());
    }

    const moduleRef = await builder.compile();
    app = moduleRef.createNestApplication();
    configureApp(app, app.get(AppConfigService), { swagger: false });
    await app.init();
    prisma = app.get(PrismaService);

    const suffix = `${Date.now()}-${Math.floor(Math.random() * 10_000)}`;
    const playerGroup = await prisma.securityGroup.findFirstOrThrow({
      where: { establishmentId: null, slug: 'player' },
      select: { id: true },
    });

    const [e1Row, e2Row] = await Promise.all([
      prisma.establishment.create({
        data: {
          name: 'Créditos E1',
          slug: `creditos-e1-${suffix}`,
          timezone: TIMEZONE,
          currency: 'COP',
          status: EstablishmentStatus.active,
        },
        select: { id: true },
      }),
      prisma.establishment.create({
        data: {
          name: 'Créditos E2',
          slug: `creditos-e2-${suffix}`,
          timezone: TIMEZONE,
          currency: 'COP',
          status: EstablishmentStatus.active,
        },
        select: { id: true },
      }),
    ]);
    e1 = e1Row.id;
    e2 = e2Row.id;

    await prisma.$transaction(async (tx) => {
      await provisionEstablishmentGroups(tx, e1);
      await provisionEstablishmentGroups(tx, e2);
    });

    async function createUser(
      label: string,
      profile?: { displayName: string; nationalId: string },
    ): Promise<FixtureUser> {
      const user = await prisma.user.create({
        data: {
          email: `creditos-${label}-${suffix}@example.test`,
          profile: profile
            ? {
                create: {
                  displayName: profile.displayName,
                  nationalId: profile.nationalId,
                },
              }
            : undefined,
        },
        select: { id: true },
      });
      await prisma.userGlobalGroup.create({
        data: {
          userId: user.id,
          groupId: playerGroup.id,
          groupScope: GroupScope.global,
        },
      });
      return { id: user.id, token: tokenFor(user.id) };
    }

    async function addMembership(
      userId: string,
      establishmentId: string,
      slug: 'owner' | 'staff',
    ): Promise<void> {
      const group = await prisma.securityGroup.findFirstOrThrow({
        where: { establishmentId, slug },
        select: { id: true },
      });
      const membership = await prisma.membership.create({
        data: { userId, establishmentId, status: MembershipStatus.active },
        select: { id: true },
      });
      await prisma.membershipGroup.create({
        data: { membershipId: membership.id, groupId: group.id, establishmentId },
      });
    }

    users.staffE1 = await createUser('staff');
    users.limitedE1 = await createUser('limited');
    users.ownerE1 = await createUser('owner1');
    users.ownerE2 = await createUser('owner2');
    // Nombre que Excel interpretaría como fórmula si el export no lo neutralizara.
    // La cédula va en el formato que exige la restricción (6-10 dígitos).
    playerNationalId = String(Date.now()).slice(-10);
    users.player = await createUser('player', {
      displayName: '=HYPERLINK("http://evil.test","abono")',
      nationalId: playerNationalId,
    });

    await addMembership(users.staffE1.id, e1, 'staff');

    // Miembro activo de la sede sin ningún grupo: pasa el `TenantGuard` y lo
    // frena el permiso del catálogo, no la membresía.
    await prisma.membership.create({
      data: {
        userId: users.limitedE1!.id,
        establishmentId: e1,
        status: MembershipStatus.active,
      },
    });

    await addMembership(users.ownerE1.id, e1, 'owner');
    await addMembership(users.ownerE2.id, e2, 'owner');

    const space = await prisma.space.create({
      data: {
        establishmentId: e1,
        name: 'Cancha Créditos',
        slug: 'cancha-creditos',
        sport: 'futbol',
        slotMinutes: 60,
      },
      select: { id: true },
    });
    spaceE1 = space.id;

    const startsAt = new Date(Date.now() + 86_400_000);
    const endsAt = new Date(startsAt.getTime() + 3_600_000);

    async function createBooking(
      establishmentId: string,
      spaceId: string,
    ): Promise<string> {
      const row = await prisma.booking.create({
        data: {
          publicCode: `CR-${randomUUID().slice(0, 12).toUpperCase()}`,
          establishmentId,
          spaceId,
          playerId: users.player!.id,
          createdByUserId: users.staffE1!.id,
          startsAt,
          endsAt,
          status: BookingStatus.completed,
          paymentMethod: PaymentMethod.cash,
          totalMinor: BOOKING_TOTAL_MINOR,
          currency: 'COP',
        },
        select: { id: true },
      });
      return row.id;
    }

    bookings.push(await createBooking(e1, spaceE1));
    bookings.push(await createBooking(e1, spaceE1));
    bookings.push(await createBooking(e1, spaceE1));

    // La sede E2 necesita su propia cancha para la reserva de aislamiento.
    const spaceE2 = await prisma.space.create({
      data: {
        establishmentId: e2,
        name: 'Cancha Créditos E2',
        slug: 'cancha-creditos-e2',
        sport: 'futbol',
        slotMinutes: 60,
      },
      select: { id: true },
    });
    bookingE2 = await createBooking(e2, spaceE2.id);
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.establishment.deleteMany({
        where: { id: { in: [e1, e2].filter(Boolean) } },
      });
      await prisma.user.deleteMany({
        where: {
          id: {
            in: Object.values(users)
              .map((user) => user?.id)
              .filter((id): id is string => typeof id === 'string'),
          },
        },
      });
    }
    if (app) await app.close();
  });

  async function openCreditAt(
    establishmentId: string,
    bookingId: string,
    who: FixtureUser,
  ): Promise<{ id: string }> {
    const response = await auth(
      request(server())
        .post(`/api/v1/establishments/${establishmentId}/credits`)
        .send({ bookingId }),
      who,
    ).expect(201);

    return { id: response.body.id as string };
  }

  async function openCredit(bookingId: string): Promise<{ id: string }> {
    return openCreditAt(e1, bookingId, users.staffE1!);
  }

  it('abre el crédito desde la reserva, con el importe y el deudor congelados', async () => {
    const response = await auth(
      request(server())
        .post(`/api/v1/establishments/${e1}/credits`)
        .send({ bookingId: bookings[0] }),
      users.staffE1!,
    ).expect(201);

    expect(response.body).toMatchObject({
      establishmentId: e1,
      bookingId: bookings[0],
      debtor: { userId: users.player!.id, nationalId: playerNationalId },
      totalMinor: BOOKING_TOTAL_MINOR.toString(),
      paidMinor: '0',
      balanceMinor: BOOKING_TOTAL_MINOR.toString(),
      status: 'open',
      payments: [],
    });

    // Una reserva ya acreditada no se puede acreditar dos veces.
    const duplicated = await auth(
      request(server())
        .post(`/api/v1/establishments/${e1}/credits`)
        .send({ bookingId: bookings[0] }),
      users.staffE1!,
    ).expect(409);
    expect(duplicated.body.code).toBe('CREDIT_ALREADY_EXISTS');
  });

  it('niega el alta a un jugador y el acceso a la sede ajena', async () => {
    // Sin membresía en la sede: la frena el guard de tenant.
    const noMembership = await auth(
      request(server())
        .post(`/api/v1/establishments/${e1}/credits`)
        .send({ bookingId: bookings[1] }),
      users.player!,
    ).expect(403);
    expect(noMembership.body.code).toBe('TENANT_FORBIDDEN');

    // Miembro activo sin `credit:manage`: la frena el catálogo de permisos.
    const denied = await auth(
      request(server())
        .post(`/api/v1/establishments/${e1}/credits`)
        .send({ bookingId: bookings[1] }),
      users.limitedE1!,
    ).expect(403);
    expect(denied.body.code).toBe('PERMISSION_DENIED');

    // Crédito real en E1 y consulta desde el dueño de E2.
    const credit = await openCredit(bookings[1]);

    const foreign = await auth(
      request(server()).get(`/api/v1/establishments/${e1}/credits/${credit.id}`),
      users.ownerE2!,
    ).expect(403);
    expect(foreign.body.code).toBe('TENANT_FORBIDDEN');

    // Y el mismo crédito pedido con el id de la sede propia no existe.
    const wrongTenant = await auth(
      request(server()).get(`/api/v1/establishments/${e2}/credits/${credit.id}`),
      users.ownerE2!,
    ).expect(404);
    expect(wrongTenant.body.code).toBe('CREDIT_NOT_FOUND');
  });

  it('serializa dos abonos simultáneos: uno cierra el crédito y el otro recibe 409', async () => {
    const credit = await openCredit(bookings[2]);

    const pay = () =>
      auth(
        request(server())
          .post(`/api/v1/establishments/${e1}/credits/${credit.id}/payments`)
          .send({
            amountMinor: Number(BOOKING_TOTAL_MINOR),
            paymentMethod: PaymentMethod.cash,
          }),
        users.staffE1!,
      );

    const [first, second] = await Promise.all([pay(), pay()]);
    const statuses = [first.status, second.status].sort((a, b) => a - b);

    expect(statuses).toEqual([201, 409]);
    const rejected = [first, second].find((response) => response.status === 409)!;
    expect(rejected.body.code).toBe('CREDIT_ALREADY_PAID');

    const detail = await auth(
      request(server()).get(`/api/v1/establishments/${e1}/credits/${credit.id}`),
      users.staffE1!,
    ).expect(200);

    expect(detail.body.status).toBe('paid');
    expect(detail.body.paidMinor).toBe(BOOKING_TOTAL_MINOR.toString());
    expect(detail.body.balanceMinor).toBe('0');
    expect(detail.body.payments).toHaveLength(1);
    expect(detail.body.closedAt).toEqual(expect.any(String));
  });

  it('rechaza el abono que supera el saldo y acepta el que lo cierra exacto', async () => {
    // El dueño de E2 opera en su propia sede: el mismo caso cubre que el
    // crédito de otra sede no se puede abrir desde E1.
    const crossTenant = await auth(
      request(server())
        .post(`/api/v1/establishments/${e1}/credits`)
        .send({ bookingId: bookingE2 }),
      users.staffE1!,
    ).expect(404);
    expect(crossTenant.body.code).toBe('BOOKING_NOT_FOUND');

    const { id: creditE2 } = await openCreditAt(e2, bookingE2, users.ownerE2!);

    const over = await auth(
      request(server())
        .post(`/api/v1/establishments/${e2}/credits/${creditE2}/payments`)
        .send({
          amountMinor: Number(BOOKING_TOTAL_MINOR) + 1,
          paymentMethod: PaymentMethod.cash,
        }),
      users.ownerE2!,
    ).expect(409);
    expect(over.body.code).toBe('CREDIT_PAYMENT_EXCEEDS_BALANCE');
    expect(over.body.details.balanceMinor).toBe(BOOKING_TOTAL_MINOR.toString());

    await auth(
      request(server())
        .post(`/api/v1/establishments/${e2}/credits/${creditE2}/payments`)
        .send({
          amountMinor: Number(BOOKING_TOTAL_MINOR),
          paymentMethod: PaymentMethod.transfer,
        }),
      users.ownerE2!,
    ).expect(201);
  });

  it('usa el importe final con descuento y nunca cierra con saldo', async () => {
    const discounted = await prisma.booking.create({
      data: {
        publicCode: `CR-${randomUUID().slice(0, 12).toUpperCase()}`,
        establishmentId: e1,
        spaceId: spaceE1,
        playerId: users.player!.id,
        createdByUserId: users.staffE1!.id,
        startsAt: new Date(Date.now() + 259_200_000),
        endsAt: new Date(Date.now() + 262_800_000),
        status: BookingStatus.completed,
        paymentMethod: PaymentMethod.cash,
        totalMinor: 90_000n,
        discountCode: 'VERANO10',
        discountPercent: 10,
        discountMinor: 10_000n,
        currency: 'COP',
      },
      select: { id: true },
    });

    const credit = await openCredit(discounted.id);
    const detail = await auth(
      request(server()).get(`/api/v1/establishments/${e1}/credits/${credit.id}`),
      users.staffE1!,
    ).expect(200);

    // El crédito congela el total final (90 000), no la tarifa base (100 000).
    expect(detail.body.totalMinor).toBe('90000');
    expect(detail.body.balanceMinor).toBe('90000');
    expect(detail.body.status).toBe('open');

    const over = await auth(
      request(server())
        .post(`/api/v1/establishments/${e1}/credits/${credit.id}/payments`)
        .send({ amountMinor: 90_001, paymentMethod: PaymentMethod.cash }),
      users.staffE1!,
    ).expect(409);
    expect(over.body.code).toBe('CREDIT_PAYMENT_EXCEEDS_BALANCE');
    expect(over.body.details.balanceMinor).toBe('90000');

    const partial = await auth(
      request(server())
        .post(`/api/v1/establishments/${e1}/credits/${credit.id}/payments`)
        .send({ amountMinor: 89_999, paymentMethod: PaymentMethod.cash }),
      users.staffE1!,
    ).expect(201);
    expect(partial.body.status).toBe('open');
    expect(partial.body.closedAt).toBeNull();

    const closing = await auth(
      request(server())
        .post(`/api/v1/establishments/${e1}/credits/${credit.id}/payments`)
        .send({ amountMinor: 1, paymentMethod: PaymentMethod.cash }),
      users.staffE1!,
    ).expect(201);
    expect(closing.body.status).toBe('paid');
    expect(closing.body.balanceMinor).toBe('0');
    expect(closing.body.closedAt).toEqual(expect.any(String));
  });

  it('exporta un XLSX real con los textos neutralizados contra fórmulas', async () => {
    const exportCredit = await openCredit(
      (
        await prisma.booking.create({
          data: {
            publicCode: `CR-${randomUUID().slice(0, 12).toUpperCase()}`,
            establishmentId: e1,
            spaceId: spaceE1,
            playerId: users.player!.id,
            createdByUserId: users.staffE1!.id,
            startsAt: new Date(Date.now() + 172_800_000),
            endsAt: new Date(Date.now() + 176_400_000),
            status: BookingStatus.completed,
            paymentMethod: PaymentMethod.cash,
            totalMinor: 250_000n,
            currency: 'COP',
          },
          select: { id: true },
        })
      ).id,
    );
    expect(exportCredit.id).toEqual(expect.any(String));

    const response = await auth(
      request(server())
        .get(`/api/v1/establishments/${e1}/credits/export`)
        .buffer(true)
        .parse((res, callback) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => callback(null, Buffer.concat(chunks)));
        }),
      users.staffE1!,
    ).expect(200);

    expect(response.headers['content-type']).toContain(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    expect(response.headers['content-disposition']).toMatch(
      /^attachment; filename="creditos-\d{4}-\d{2}-\d{2}\.xlsx"$/,
    );

    const file = response.body as Buffer;
    expect(file.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));

    const entries = unzipEntries(file);
    expect(entries.has('xl/worksheets/sheet1.xml')).toBe(true);

    const sheet = entries.get('xl/worksheets/sheet1.xml') as string;
    // El nombre empieza por '=' y viaja con apóstrofo, nunca como fórmula.
    expect(sheet).toContain("&apos;=HYPERLINK");
    expect(sheet).not.toContain('<f>');
    expect(sheet).toContain('Pagado');
    expect(sheet).toContain('Pendiente');
  });
});
