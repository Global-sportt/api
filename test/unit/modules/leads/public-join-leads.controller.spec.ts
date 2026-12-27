import type { INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { createValidationPipe } from '@/common/validation/validation';
import type { JoinLeadDto } from '@/modules/leads/dto/join-lead.dto';
import {
  PublicJoinLeadsController,
} from '@/modules/leads/public-join-leads.controller';
import { JoinLeadsService } from '@/modules/leads/join-leads.service';

/**
 * Cuerpo exacto que produce `toJoinLeadPayload` del sitio público
 * (`cliente-cu-integracion/src/public/joinLead.ts`). Si el DTO cambia, este
 * literal deja de pasar y el formulario real fallaría en producción.
 */
const clientPayload = {
  businessName: 'Canchas El Estadio',
  city: 'Medellín',
  sports: ['futbol', 'padel'],
  contactName: 'Ana Pérez',
  contactEmail: 'ana@sede.co',
  contactPhone: '+57 300 111 2233',
  consent: true,
  consentVersion: '0.1',
  source: 'web:/unete',
};

describe('POST /public/join-leads (HTTP)', () => {
  let app: INestApplication;
  let submit: jest.Mock;

  beforeEach(async () => {
    submit = jest.fn().mockResolvedValue(undefined);

    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 120 }])],
      controllers: [PublicJoinLeadsController],
      providers: [
        { provide: JoinLeadsService, useValue: { submit } },
        // Igual que AppModule: la guarda global no debe exigir token aquí.
        { provide: APP_GUARD, useClass: JwtAuthGuard },
        { provide: APP_GUARD, useClass: ThrottlerGuard },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    // `RequestContextMiddleware` hace esto en la app real; aquí basta con
    // fijar el id para comprobar que la traza llega al servicio.
    app.use((req: { id?: string }, _res: unknown, next: () => void) => {
      req.id = 'req-test';
      next();
    });
    app.useGlobalPipes(createValidationPipe());
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('acepta el cuerpo exacto del formulario público con 202', async () => {
    const response = await request(app.getHttpServer())
      .post('/public/join-leads')
      .send(clientPayload);

    expect(response.status).toBe(202);
    expect(response.body).toEqual({
      message:
        'Recibimos tu solicitud de sede. Te escribiremos al contacto que dejaste.',
    });
    expect(submit).toHaveBeenCalledTimes(1);

    const dto = submit.mock.calls[0][0] as JoinLeadDto;
    expect(dto).toMatchObject(clientPayload);
    expect(submit.mock.calls[0][1]).toMatchObject({
      requestId: expect.any(String),
    });
  });

  it('no devuelve datos personales en la respuesta', async () => {
    const response = await request(app.getHttpServer())
      .post('/public/join-leads')
      .send(clientPayload);

    const body = JSON.stringify(response.body);
    expect(body).not.toContain('ana@sede.co');
    expect(body).not.toContain('+57 300 111 2233');
    expect(body).not.toContain('Canchas El Estadio');
    expect(body).not.toContain('sedes@globalsport.co');
  });

  it('rechaza un campo extra en vez de ignorarlo', async () => {
    const response = await request(app.getHttpServer())
      .post('/public/join-leads')
      .send({ ...clientPayload, notifyTo: 'atacante@ejemplo.com' });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
    expect(submit).not.toHaveBeenCalled();
  });

  it('exige el consentimiento explícito', async () => {
    const response = await request(app.getHttpServer())
      .post('/public/join-leads')
      .send({ ...clientPayload, consent: false });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
    expect(JSON.stringify(response.body.details)).toContain(
      'autorización para tratar los datos',
    );
    expect(submit).not.toHaveBeenCalled();
  });

  it('exige la versión del consentimiento', async () => {
    const { consentVersion: _omitted, ...withoutVersion } = clientPayload;

    const response = await request(app.getHttpServer())
      .post('/public/join-leads')
      .send(withoutVersion);

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
    expect(submit).not.toHaveBeenCalled();
  });

  it('rechaza un deporte que no está en el catálogo', async () => {
    const response = await request(app.getHttpServer())
      .post('/public/join-leads')
      .send({ ...clientPayload, sports: ['futbol', 'golf'] });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
    expect(submit).not.toHaveBeenCalled();
  });

  it('rechaza un correo de contacto inválido', async () => {
    const response = await request(app.getHttpServer())
      .post('/public/join-leads')
      .send({ ...clientPayload, contactEmail: 'no-es-correo' });

    expect(response.status).toBe(400);
    expect(submit).not.toHaveBeenCalled();
  });

  it('limita a 5 envíos por minuto y por IP', async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const accepted = await request(app.getHttpServer())
        .post('/public/join-leads')
        .send(clientPayload);
      expect(accepted.status).toBe(202);
    }

    const blocked = await request(app.getHttpServer())
      .post('/public/join-leads')
      .send(clientPayload);

    expect(blocked.status).toBe(429);
    expect(submit).toHaveBeenCalledTimes(5);
  });
});
