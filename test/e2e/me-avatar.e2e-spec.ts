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
import { sign } from 'jsonwebtoken';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { configureApp } from '@/app.setup';
import {
  AUTHORIZATION_SERVICE,
  PLAN_KIND,
  type AuthorizationService,
} from '@/common/authz/authorization.types';
import { provisionEstablishmentGroups } from '@/common/authz/establishment-groups';
import { AppConfigService } from '@/config/app-config.service';
import { PrismaService } from '@/prisma/prisma.service';
import {
  applyE2eStorageEnv,
  ensurePublicReadBucket,
  getPublicObject,
  putPresigned,
  readE2eS3Config,
} from './support/e2e-s3';

jest.setTimeout(90_000);

/**
 * Foto de perfil del cliente de punta a punta.
 *
 * El flujo real del portal es: `POST /me/uploads/avatar` (la API firma) → PUT
 * a la URL firmada → `PATCH /me/profile` con `avatarUrl` y `birthDate` →
 * recarga (`GET /auth/me` y la ficha de `GET /establishments/:id/customers`).
 * Aquí el PUT y el GET van contra un almacenamiento compatible S3 aislado en
 * loopback con credenciales efímeras, así que la firma SigV4 se valida de
 * verdad y nadie toca R2/Cloudflare.
 *
 * Requiere `E2E_S3_ENDPOINT` (https en loopback), `E2E_S3_BUCKET`,
 * `E2E_S3_ACCESS_KEY_ID` y `E2E_S3_SECRET_ACCESS_KEY` apuntando a un servidor
 * S3 compatible ya sembrado con el bucket; sin `E2E_S3_ENDPOINT` la suite se
 * omite. Ejemplo con versitygw + Postgres efímero en el worker:
 * `jest --config test/jest-e2e.json --runInBand test/e2e/me-avatar.e2e-spec.ts`.
 */

const MAX_IMAGE_BYTES = Number(process.env.E2E_S3_MAX_BYTES ?? 4096);
const storage = readE2eS3Config();
const R2_ENV_KEYS = [
  'R2_ACCOUNT_ID',
  'R2_BUCKET',
  'R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY',
  'R2_ENDPOINT',
  'R2_PUBLIC_BASE_URL',
  'R2_UPLOAD_URL_TTL_SECONDS',
  'R2_MAX_IMAGE_BYTES',
  'R2_ALLOWED_CONTENT_TYPES',
] as const;
const ORIGINAL_R2_ENV = new Map(
  R2_ENV_KEYS.map((key) => [key, process.env[key]]),
);

if (storage) applyE2eStorageEnv(storage, MAX_IMAGE_BYTES);

/**
 * La suite necesita un almacenamiento compatible S3 real en loopback: el
 * docblock de arriba promete omitirse cuando no está configurado y antes
 * fallaba, lo que rompía `npm run test:e2e` en cualquier entorno sin S3. Con
 * `E2E_S3_ENDPOINT` presente se ejecuta entera (incluidas las firmas reales).
 */
const describeWithStorage = storage ? describe : describe.skip;

const ORIGIN = 'http://localhost:5173';
const BIRTH_DATE = '1995-04-23';

const scopePdp: AuthorizationService = {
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
    return false;
  },
  async plan() {
    return { kind: PLAN_KIND.ALWAYS_DENIED };
  },
};

interface UploadTicket {
  uploadUrl: string;
  method: string;
  headers: Record<string, string>;
  key: string;
  publicUrl: string;
  expiresAt: string;
  maxBytes: number;
  sizeBytes: number;
}

interface FixtureUser {
  id: string;
  email: string;
  token: string;
}

interface CustomerBody {
  id: string;
  avatarUrl: string | null;
  birthDate: string | null;
}

let app: INestApplication;
let prisma: PrismaService;
let establishmentId: string;
let player: FixtureUser;
let other: FixtureUser;
let owner: FixtureUser;

function tokenFor(userId: string): string {
  return sign(
    { sub: userId, sid: randomUUID(), typ: 'access' },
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

function withBearer(builder: request.Test, token: string): request.Test {
  return builder.set('Authorization', `Bearer ${token}`).set('Origin', ORIGIN);
}

async function createUser(label: string, playerGroupId: string): Promise<FixtureUser> {
  const user = await prisma.user.create({
    data: {
      email: `avatar-${label}-${Date.now()}-${Math.floor(Math.random() * 10000)}@example.test`,
      emailVerifiedAt: new Date(),
    },
    select: { id: true, email: true },
  });

  await prisma.userGlobalGroup.create({
    data: { userId: user.id, groupId: playerGroupId, groupScope: GroupScope.global },
  });

  return { ...user, token: tokenFor(user.id) };
}

async function addMembership(userId: string, slug: 'owner'): Promise<void> {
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

async function createBookingFor(userId: string): Promise<void> {
  const space = await prisma.space.create({
    data: {
      establishmentId,
      slug: `avatar-${Date.now()}`,
      name: 'Cancha Avatar',
      sport: 'futbol',
    },
    select: { id: true },
  });
  const startsAt = new Date('2026-10-05T15:00:00.000Z');

  await prisma.booking.create({
    data: {
      publicCode: `AVT-${randomUUID()}`,
      establishmentId,
      spaceId: space.id,
      playerId: userId,
      createdByUserId: userId,
      startsAt,
      endsAt: new Date(startsAt.getTime() + 60 * 60 * 1000),
      status: BookingStatus.confirmed,
      paymentMethod: PaymentMethod.cash,
      totalMinor: 50000n,
      currency: 'COP',
    },
  });
}

function presignAvatar(token: string): request.Test {
  return withBearer(
    request(app.getHttpServer()).post('/api/v1/me/uploads/avatar'),
    token,
  ).send({ contentType: 'image/png', sizeBytes: 512 });
}

function patchProfile(token: string, body: Record<string, unknown>): request.Test {
  return withBearer(
    request(app.getHttpServer()).patch('/api/v1/me/profile'),
    token,
  ).send(body);
}

function listCustomers(token: string): request.Test {
  return withBearer(
    request(app.getHttpServer()).get(
      `/api/v1/establishments/${establishmentId}/customers`,
    ),
    token,
  );
}

async function uploadAvatar(token: string): Promise<UploadTicket> {
  const ticket = (await presignAvatar(token).expect(201)).body as UploadTicket;
  // La firma cubre `content-length`: el cuerpo debe pesar exactamente lo
  // declarado, como el archivo real que sube el navegador.
  const retention = await putPresigned(
    ticket.uploadUrl,
    Buffer.alloc(ticket.sizeBytes, 1),
    'image/png',
  );
  expect(retention.status).toBe(200);
  return ticket;
}

describeWithStorage('Foto de perfil del cliente (HTTP + almacenamiento S3 e2e)', () => {
  beforeAll(async () => {
    const builder = Test.createTestingModule({ imports: [AppModule] });

    if (process.env.E2E_REAL_CERBOS !== '1') {
      builder.overrideProvider(AUTHORIZATION_SERVICE).useValue(scopePdp);
    }

    const moduleRef = await builder.compile();
    app = moduleRef.createNestApplication();
    configureApp(app, app.get(AppConfigService), { swagger: false });
    await app.init();
    prisma = app.get(PrismaService);

    const playerGroup = await prisma.securityGroup.findFirstOrThrow({
      where: { establishmentId: null, slug: 'player' },
      select: { id: true },
    });
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    const establishment = await prisma.establishment.create({
      data: {
        name: `Avatar ${suffix}`,
        slug: `avatar-${suffix}`,
        timezone: 'America/Bogota',
        currency: 'COP',
        status: EstablishmentStatus.active,
      },
      select: { id: true },
    });
    establishmentId = establishment.id;

    await prisma.$transaction(async (tx) => {
      await provisionEstablishmentGroups(tx, establishmentId);
    });

    player = await createUser('player', playerGroup.id);
    other = await createUser('other', playerGroup.id);
    owner = await createUser('owner', playerGroup.id);
    await addMembership(owner.id, 'owner');
    await createBookingFor(player.id);
  });

  afterAll(async () => {
    // Solo se borra la sede creada por esta suite: si `beforeAll` falló antes
    // de asignarla, `id: undefined` haría que Prisma omitiera el filtro y
    // borrara todas las sedes de la base de pruebas.
    if (prisma && establishmentId) {
      await prisma.establishment.deleteMany({ where: { id: establishmentId } });
      await prisma.user.deleteMany({
        where: { id: { in: [player?.id, other?.id, owner?.id].filter(Boolean) } },
      });
    }
    if (app) await app.close();

    for (const [key, value] of ORIGINAL_R2_ENV) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('firma la foto bajo users/<userId>/avatar con el tipo y el tope vigentes', async () => {
    expect(storage).not.toBeNull();
    await ensurePublicReadBucket(storage!);

    const response = await presignAvatar(player.token).expect(201);
    const ticket = response.body as UploadTicket;

    expect(ticket.method).toBe('PUT');
    expect(ticket.key).toMatch(
      new RegExp(`^users/${player.id}/avatar/[0-9a-f-]{36}\\.png$`),
    );
    expect(ticket.headers['Content-Type']).toBe('image/png');
    // Cabecera prohibida para JS: no se pide, pero sigue firmada.
    expect(ticket.headers).not.toHaveProperty('Content-Length');
    expect(ticket.sizeBytes).toBe(512);
    expect(ticket.uploadUrl.startsWith(`${storage!.endpoint}/`)).toBe(true);
    expect(ticket.uploadUrl).toContain('X-Amz-Signature=');
    expect(ticket.publicUrl).toBe(`${storage!.endpoint}/${storage!.bucket}/${ticket.key}`);
    expect(ticket.maxBytes).toBe(MAX_IMAGE_BYTES);
    expect(new Date(ticket.expiresAt).getTime()).toBeGreaterThan(Date.now());
  });

  it('rechaza una firma ausente, alterada o de otra key, y un tipo o tamaño distinto', async () => {
    const ticket = (await presignAvatar(player.token).expect(201))
      .body as UploadTicket;
    const body = Buffer.alloc(ticket.sizeBytes, 7);

    // Sin la query de firma, el almacenamiento no acepta el PUT.
    const unsigned = ticket.uploadUrl.split('?')[0];
    expect((await putPresigned(unsigned, body, 'image/png')).status).toBe(403);

    // Firma alterada.
    const tampered = ticket.uploadUrl.replace(
      /X-Amz-Signature=[0-9a-f]{8}/,
      'X-Amz-Signature=00000000',
    );
    expect((await putPresigned(tampered, body, 'image/png')).status).toBe(403);

    // Se cambia la key conservando la firma: no puede escribir en otro usuario.
    const otherKey = ticket.uploadUrl.replace(
      `users/${player.id}/`,
      `users/${other.id}/`,
    );
    expect((await putPresigned(otherKey, body, 'image/png')).status).toBe(403);

    // `content-type` está firmado: otro tipo invalida la firma.
    expect((await putPresigned(ticket.uploadUrl, body, 'image/jpeg')).status).toBe(
      403,
    );

    // `content-length` también: un cuerpo mayor o menor que el declarado no
    // entra aunque la firma y el tipo sean correctos.
    expect(
      (
        await putPresigned(
          ticket.uploadUrl,
          Buffer.alloc(ticket.sizeBytes + 1, 7),
          'image/png',
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await putPresigned(
          ticket.uploadUrl,
          Buffer.alloc(ticket.sizeBytes - 1, 7),
          'image/png',
        )
      ).status,
    ).toBe(403);

    // La URL intacta sí sube y el objeto queda disponible en el dominio público.
    expect((await putPresigned(ticket.uploadUrl, body, 'image/png')).status).toBe(
      200,
    );
    const publicObject = await getPublicObject(ticket.publicUrl);
    expect(publicObject.status).toBe(200);
    expect(publicObject.body.equals(body)).toBe(true);
    expect(publicObject.headers['content-type']).toBe('image/png');
  });

  it('guarda fecha y foto, y la recarga las devuelve al cliente', async () => {
    const ticket = await uploadAvatar(player.token);

    const patched = await patchProfile(player.token, {
      birthDate: BIRTH_DATE,
      avatarUrl: ticket.publicUrl,
    }).expect(200);

    expect(patched.body).toMatchObject({
      userId: player.id,
      birthDate: BIRTH_DATE,
      avatarUrl: ticket.publicUrl,
    });

    const me = await withBearer(
      request(app.getHttpServer()).get('/api/v1/auth/me'),
      player.token,
    ).expect(200);
    expect(me.body).toMatchObject({
      id: player.id,
      birthDate: BIRTH_DATE,
      avatarUrl: ticket.publicUrl,
    });

    const stored = await prisma.profile.findUniqueOrThrow({
      where: { userId: player.id },
      select: { avatarUrl: true, birthDate: true },
    });
    expect(stored.avatarUrl).toBe(ticket.publicUrl);
    expect(stored.birthDate?.toISOString().slice(0, 10)).toBe(BIRTH_DATE);
  });

  it('la ficha de clientes de la sede muestra la foto y la fecha del cliente', async () => {
    const ticket = await uploadAvatar(player.token);
    await patchProfile(player.token, {
      birthDate: BIRTH_DATE,
      avatarUrl: ticket.publicUrl,
    }).expect(200);

    const response = await listCustomers(owner.token).expect(200);
    const customer = (response.body as CustomerBody[]).find(
      (candidate) => candidate.id === player.id,
    );

    expect(customer).toMatchObject({
      id: player.id,
      avatarUrl: ticket.publicUrl,
      birthDate: BIRTH_DATE,
    });

    // El jugador sin membresía no ve la cartera de la sede.
    const denied = await listCustomers(player.token);
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe('TENANT_FORBIDDEN');
  });

  it('al cambiar la foto, la recarga y la ficha muestran la nueva', async () => {
    const first = await uploadAvatar(player.token);
    await patchProfile(player.token, { avatarUrl: first.publicUrl }).expect(200);

    const second = await uploadAvatar(player.token);
    await patchProfile(player.token, { avatarUrl: second.publicUrl }).expect(200);

    const me = await withBearer(
      request(app.getHttpServer()).get('/api/v1/auth/me'),
      player.token,
    ).expect(200);
    expect((me.body as { avatarUrl: string }).avatarUrl).toBe(second.publicUrl);

    const customers = await listCustomers(owner.token).expect(200);
    const customer = (customers.body as CustomerBody[]).find(
      (candidate) => candidate.id === player.id,
    );
    expect(customer?.avatarUrl).toBe(second.publicUrl);
    expect(second.key).not.toBe(first.key);
  });

  it('cada cuenta firma y edita sólo su propio perfil', async () => {
    const playerTicket = await uploadAvatar(player.token);
    await patchProfile(player.token, {
      birthDate: BIRTH_DATE,
      avatarUrl: playerTicket.publicUrl,
    }).expect(200);

    const otherTicket = await uploadAvatar(other.token);
    expect(otherTicket.key).toMatch(
      new RegExp(`^users/${other.id}/avatar/[0-9a-f-]{36}\\.png$`),
    );
    expect(otherTicket.key).not.toContain(player.id);

    // La foto del primero no se puede adoptar: sólo vale la ruta propia.
    const stolen = await patchProfile(other.token, {
      avatarUrl: playerTicket.publicUrl,
    });
    expect(stolen.status).toBe(400);
    expect(stolen.body.code).toBe('VALIDATION_ERROR');

    await patchProfile(other.token, {
      birthDate: '1990-01-02',
      avatarUrl: otherTicket.publicUrl,
    }).expect(200);

    // La foto y la fecha del primero siguen intactas.
    const me = await withBearer(
      request(app.getHttpServer()).get('/api/v1/auth/me'),
      player.token,
    ).expect(200);
    expect(me.body).toMatchObject({
      id: player.id,
      birthDate: BIRTH_DATE,
      avatarUrl: playerTicket.publicUrl,
    });
  });

  it('rechaza tipo y tamaño declarados fuera de rango sin firmar', async () => {
    const cases = [
      { contentType: 'image/svg+xml', sizeBytes: 512 },
      { contentType: 'text/html', sizeBytes: 512 },
      { sizeBytes: 512 },
      { contentType: 'image/png', sizeBytes: 0 },
      { contentType: 'image/png', sizeBytes: 1.5 },
      { contentType: 'image/png', sizeBytes: MAX_IMAGE_BYTES + 1 },
    ];

    for (const body of cases) {
      const response = await withBearer(
        request(app.getHttpServer()).post('/api/v1/me/uploads/avatar'),
        player.token,
      ).send(body);
      expect(response.status).toBe(400);
      expect(response.body.code).toBe('VALIDATION_ERROR');
    }
  });

  it('rechaza avatarUrl fuera del dominio, http y un body vacío', async () => {
    for (const body of [
      { avatarUrl: 'https://evil.example.com/users/x/avatar/a.png' },
      { avatarUrl: `http://127.0.0.1/users/x/avatar/a.png` },
      { avatarUrl: '//evil.example.com/a.png' },
      {},
      { birthDate: '2999-01-01' },
      { birthDate: '1995-02-30' },
    ]) {
      const response = await patchProfile(player.token, body);
      expect(response.status).toBe(400);
      expect(response.body.code).toBe('VALIDATION_ERROR');
    }
  });

  it('exige sesión para firmar la subida y para editar el perfil', async () => {
    const upload = await request(app.getHttpServer())
      .post('/api/v1/me/uploads/avatar')
      .set('Origin', ORIGIN)
      .send({ contentType: 'image/png', sizeBytes: 512 });
    expect(upload.status).toBe(401);
    expect(upload.body.code).toBe('UNAUTHENTICATED');

    const profile = await request(app.getHttpServer())
      .patch('/api/v1/me/profile')
      .set('Origin', ORIGIN)
      .send({ birthDate: BIRTH_DATE });
    expect(profile.status).toBe(401);
    expect(profile.body.code).toBe('UNAUTHENTICATED');
  });
});
