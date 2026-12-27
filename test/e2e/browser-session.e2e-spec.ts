import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { configureApp } from '@/app.setup';
import { AppConfigService } from '@/config/app-config.service';
import { PrismaService } from '@/prisma/prisma.service';
import { buildE2eRegisterBody } from './support/e2e-register-body';

const ORIGIN = 'http://localhost:5173';
const PASSWORD = 'frase-segura-2026';

let app: INestApplication;
let prisma: PrismaService;
let ipCounter = 0;

function nextIp(): string {
  ipCounter += 1;
  return `10.20.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`;
}

function server() {
  return app.getHttpServer();
}

async function registerAndVerify(): Promise<{ email: string; ip: string }> {
  const ip = nextIp();
  const email = `portal-${Date.now()}-${ipCounter}@example.com`;

  const registered = await request(server())
    .post('/api/v1/auth/register')
    .set('Origin', ORIGIN)
    .set('X-Forwarded-For', ip)
    .send(buildE2eRegisterBody(email, PASSWORD, 'Sesión de portal'))
    .expect(201);

  const token = registered.body?.dev?.verificationToken;
  expect(typeof token).toBe('string');

  await request(server())
    .post('/api/v1/auth/verify-email')
    .set('Origin', ORIGIN)
    .set('X-Forwarded-For', ip)
    .send({ token })
    .expect(200);

  return { email, ip };
}

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();

  app = moduleRef.createNestApplication();
  configureApp(app, app.get(AppConfigService), { swagger: false });
  await app.init();
  prisma = app.get(PrismaService);

  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE "auth_events", "oauth_states", "refresh_tokens", "sessions", "verification_tokens", "oauth_accounts", "profiles", "users" RESTART IDENTITY CASCADE',
  );
});

afterAll(async () => {
  await app.close();
});

describe('Procedencia de la sesión del portal (HTTP e2e)', () => {
  it('rechaza una escritura con cookie de portal sin Origin ni metadatos', async () => {
    const { email, ip } = await registerAndVerify();
    const agent = request.agent(server());
    const login = await agent
      .post('/api/v1/auth/login')
      .set('Origin', ORIGIN)
      .set('X-Forwarded-For', ip)
      .send({ email, password: PASSWORD })
      .expect(200);

    const response = await agent
      .post('/api/v1/auth/logout')
      .set('X-CSRF-Token', login.body.csrfToken as string)
      .set('X-Forwarded-For', ip)
      .send({})
      .expect(403);

    expect(response.body.code).toBe('ORIGIN_REQUIRED');
  });

  it('rechaza la audiencia web sin Origin ni metadatos aunque no haya cookie', async () => {
    const { email, ip } = await registerAndVerify();
    const login = await request(server())
      .post('/api/v1/auth/login')
      .set('Origin', ORIGIN)
      .set('X-Forwarded-For', ip)
      .send({ email, password: PASSWORD })
      .expect(200);

    const response = await request(server())
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${login.body.accessToken as string}`)
      .set('X-Forwarded-For', ip)
      .send({})
      .expect(403);

    expect(response.body.code).toBe('ORIGIN_REQUIRED');
  });

  it('deja pasar la sesión web si el navegador envía Fetch Metadata', async () => {
    const { email, ip } = await registerAndVerify();
    const login = await request(server())
      .post('/api/v1/auth/login')
      .set('Origin', ORIGIN)
      .set('X-Forwarded-For', ip)
      .send({ email, password: PASSWORD })
      .expect(200);

    const response = await request(server())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${login.body.accessToken as string}`)
      .set('Sec-Fetch-Site', 'same-origin')
      .set('Sec-Fetch-Mode', 'cors')
      .set('Sec-Fetch-Dest', 'empty')
      .set('X-Forwarded-For', ip)
      .expect(200);

    expect(response.body.email).toBe(email);
  });

  it('no afecta al cliente móvil autenticado sin cabeceras de navegador', async () => {
    const { email, ip } = await registerAndVerify();
    const login = await request(server())
      .post('/api/v1/auth/login')
      .set('X-Forwarded-For', ip)
      .send({ email, password: PASSWORD, client: 'mobile' })
      .expect(200);

    expect(typeof login.body.refreshToken).toBe('string');

    const refreshed = await request(server())
      .post('/api/v1/auth/refresh')
      .set('X-Forwarded-For', ip)
      .send({ refreshToken: login.body.refreshToken as string })
      .expect(200);

    expect(refreshed.body.accessToken).toEqual(expect.any(String));
  });

  it('exime el webhook de la pasarela de Origin y metadatos', async () => {
    const response = await request(server())
      .post('/api/v1/webhooks/davipay')
      .send({})
      .expect(400);

    expect(response.body.code).not.toBe('ORIGIN_REQUIRED');
  });
});
