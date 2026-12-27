import { AppError } from '@/common/errors/app-error';
import type { AppConfigService } from '@/config/app-config.service';
import type {
  MailTransport,
} from '@/modules/auth/services/mail-transport.service';
import type { JoinLeadDto } from '@/modules/leads/dto/join-lead.dto';
import {
  JOIN_LEAD_DUPLICATE_WINDOW_MS,
} from '@/modules/leads/join-lead.constants';
import { JoinLeadsService } from '@/modules/leads/join-leads.service';
import { BUSINESS_AND_CITY, BUSINESS_NAME, CITY, CITY_FILTER, CONTACT_EMAIL, CONTACT_PHONE, MESSY_BUSINESS_NAME, MESSY_CITY, OTHER_BUSINESS_NAME, OTHER_CITY, SALES_INBOX_EMAIL } from './mocks/lead-fixtures';


const lead: JoinLeadDto = {
  businessName: BUSINESS_NAME,
  city: OTHER_CITY,
  sports: ['futbol', 'padel'],
  contactName: 'Ana Pérez',
  contactEmail: CONTACT_EMAIL,
  contactPhone: CONTACT_PHONE,
  consent: true,
  consentVersion: '0.1',
  source: 'web:/unete',
};

const meta = { requestId: 'req-1', ipHash: 'ip-hash' };

interface Harness {
  service: JoinLeadsService;
  transport: { deliverStrict: jest.Mock };
  logger: { raw: { info: jest.Mock; error: jest.Mock } };
}

function buildHarness(
  options: { notifyTo?: string; consentVersion?: string } = {},
): Harness {
  const config = {
    env: {
      PII_HASH_SECRET: 'test-pii-secret-0123456789',
      LEADS_NOTIFY_TO: options.notifyTo ?? SALES_INBOX_EMAIL,
      LEADS_CONSENT_VERSION: options.consentVersion ?? '0.1',
    },
  } as unknown as AppConfigService;

  const transport = { deliverStrict: jest.fn().mockResolvedValue(undefined) };
  const logger = { raw: { info: jest.fn(), error: jest.fn() } };

  return {
    service: new JoinLeadsService(
      config,
      transport as unknown as MailTransport,
      logger as never,
    ),
    transport,
    logger,
  };
}

async function caught(promise: Promise<unknown>): Promise<AppError> {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason as AppError,
  );
  expect(error).toBeInstanceOf(AppError);
  return error as AppError;
}

interface SentMail {
  to: string;
  subject: string;
  text: string;
  html: string;
  images: string[];
}

function sentMail(transport: Harness['transport']): SentMail {
  return transport.deliverStrict.mock.calls[0][0] as SentMail;
}

describe('JoinLeadsService', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('notifica solo al buzón de negocio configurado en el servidor', async () => {
    const { service, transport } = buildHarness({
      notifyTo: 'Sedes@GlobalSport.co, comercial@globalsport.co',
    });

    await service.submit(lead, meta);

    expect(transport.deliverStrict).toHaveBeenCalledTimes(1);
    const mail = sentMail(transport);
    expect(mail.to).toBe('sedes@globalsport.co, comercial@globalsport.co');
    expect(mail.subject).toContain(BUSINESS_NAME);
    expect(mail.text).toContain('Consentimiento: Aceptado (versión 0.1)');
    expect(mail.text).toContain('Traza: req-1');
    expect(mail.images).toEqual([]);
    expect(transport.deliverStrict.mock.calls[0][1]).toMatchObject({
      notConfigured: 'LEAD_NOTIFICATIONS_NOT_CONFIGURED',
      failed: 'LEAD_NOTIFICATION_FAILED',
    });
  });

  it('falla con 503 si no hay destinatario configurado, sin enviar nada', async () => {
    const { service, transport, logger } = buildHarness({ notifyTo: '   ' });

    const error = await caught(service.submit(lead, meta));

    expect(error.code).toBe('LEAD_NOTIFICATIONS_NOT_CONFIGURED');
    expect(error.getStatus()).toBe(503);
    expect(transport.deliverStrict).not.toHaveBeenCalled();
    expect(logger.raw.error).toHaveBeenCalledTimes(1);
  });

  it('rechaza una versión de consentimiento que el servidor no acepta', async () => {
    const { service, transport } = buildHarness({ consentVersion: '0.2' });

    const error = await caught(service.submit(lead, meta));

    expect(error.code).toBe('CONSENT_VERSION_UNSUPPORTED');
    expect(error.getStatus()).toBe(400);
    expect(transport.deliverStrict).not.toHaveBeenCalled();
  });

  it('propaga el 503 del transporte cuando el SMTP no está configurado', async () => {
    const { service, transport } = buildHarness();
    transport.deliverStrict.mockRejectedValueOnce(
      new AppError(
        503,
        'LEAD_NOTIFICATIONS_NOT_CONFIGURED',
        'El envío de correos no está configurado.',
      ),
    );

    const error = await caught(service.submit(lead, meta));

    expect(error.code).toBe('LEAD_NOTIFICATIONS_NOT_CONFIGURED');
    expect(error.getStatus()).toBe(503);
  });

  it('propaga el fallo de entrega con su propio código', async () => {
    const { service, transport } = buildHarness();
    transport.deliverStrict.mockRejectedValueOnce(
      new AppError(
        503,
        'LEAD_NOTIFICATION_FAILED',
        'No pudimos registrar la solicitud.',
      ),
    );

    const error = await caught(service.submit(lead, meta));

    expect(error.code).toBe('LEAD_NOTIFICATION_FAILED');
    expect(error.getStatus()).toBe(503);
  });

  it('no vuelve a enviar una solicitud idéntica dentro de la ventana', async () => {
    const { service, transport } = buildHarness();

    await service.submit(lead, meta);
    await expect(service.submit(lead, meta)).resolves.toBeUndefined();

    expect(transport.deliverStrict).toHaveBeenCalledTimes(1);
  });

  it('no descarta solicitudes del mismo negocio con otra ciudad, deportes o contacto', async () => {
    const { service, transport } = buildHarness();

    await service.submit(lead, meta);
    await service.submit({ ...lead, city: CITY }, meta);
    await service.submit({ ...lead, sports: ['baloncesto'] }, meta);
    await service.submit({ ...lead, contactName: 'Luis Gómez' }, meta);

    expect(transport.deliverStrict).toHaveBeenCalledTimes(4);
  });

  it('no confunde el negocio con la ciudad cuando el valor trae el separador', async () => {
    // `'Club Norte|Bogotá'` + `'Medellín'` y `'Club Norte'` + `'Bogotá|Medellín'`
    // coincidían al unir la huella con `|`: la segunda se descartaba como
    // duplicada y nunca llegaba al buzón de negocio.
    const { service, transport } = buildHarness();

    await service.submit(
      { ...lead, businessName: BUSINESS_AND_CITY, city: OTHER_CITY },
      meta,
    );
    await service.submit(
      { ...lead, businessName: OTHER_BUSINESS_NAME, city: CITY_FILTER },
      meta,
    );

    expect(transport.deliverStrict).toHaveBeenCalledTimes(2);
  });

  it('normaliza mayúsculas y espacios al comparar la huella', async () => {
    const { service, transport } = buildHarness();

    await service.submit(lead, meta);
    await service.submit(
      {
        ...lead,
        businessName: MESSY_BUSINESS_NAME,
        city: MESSY_CITY,
        contactName: 'ana pérez',
        sports: ['padel', 'futbol'],
      },
      meta,
    );

    expect(transport.deliverStrict).toHaveBeenCalledTimes(1);
  });

  it('vuelve a enviar cuando la ventana de deduplicación ya venció', async () => {
    const now = Date.now();
    const spy = jest.spyOn(Date, 'now').mockReturnValue(now);
    const { service, transport } = buildHarness();

    await service.submit(lead, meta);
    spy.mockReturnValue(now + JOIN_LEAD_DUPLICATE_WINDOW_MS + 1);
    await service.submit(lead, meta);

    expect(transport.deliverStrict).toHaveBeenCalledTimes(2);
  });

  it('un envío fallido no se recuerda: el reintento vuelve a intentarlo', async () => {
    const { service, transport } = buildHarness();
    transport.deliverStrict.mockRejectedValueOnce(
      new AppError(
        503,
        'LEAD_NOTIFICATION_FAILED',
        'No pudimos registrar la solicitud.',
      ),
    );

    const error = await caught(service.submit(lead, meta));
    expect(error.code).toBe('LEAD_NOTIFICATION_FAILED');

    await service.submit(lead, meta);
    expect(transport.deliverStrict).toHaveBeenCalledTimes(2);
  });

  it('registra hash del correo y de la IP, nunca los datos en claro', async () => {
    const { service, logger } = buildHarness();

    await service.submit(lead, meta);

    const logged = JSON.stringify(logger.raw.info.mock.calls);
    expect(logged).not.toContain(CONTACT_EMAIL);
    expect(logged).not.toContain(CONTACT_PHONE);
    expect(logged).toContain('"event":"join_lead_received"');
    expect(logged).toContain('emailHash');
    expect(logged).toContain('ipHash');
  });
});
