import {
  buildJoinLeadNotification,
} from '@/modules/leads/join-lead-notification';

const data = {
  businessName: 'Canchas El Estadio',
  city: 'Medellín',
  sports: ['futbol', 'padel'] as const,
  contactName: 'Ana Pérez',
  contactEmail: 'ana@sede.co',
  contactPhone: '+57 300 111 2233',
  consentVersion: '0.1',
  source: 'web:/unete',
};

const receivedAt = new Date('2026-12-13T10:00:00.000Z');

describe('buildJoinLeadNotification', () => {
  it('incluye todos los campos de la solicitud y el consentimiento aceptado', () => {
    const notification = buildJoinLeadNotification(
      { ...data, sports: [...data.sports] },
      { receivedAt, traceId: 'req-1' },
    );

    expect(notification.subject).toBe(
      'Nueva solicitud de sede: Canchas El Estadio',
    );
    expect(notification.text).toContain('Negocio: Canchas El Estadio');
    expect(notification.text).toContain('Ciudad: Medellín');
    expect(notification.text).toContain('Deportes: Fútbol, Pádel');
    expect(notification.text).toContain('Contacto: Ana Pérez');
    expect(notification.text).toContain('Correo: ana@sede.co');
    expect(notification.text).toContain('Teléfono: +57 300 111 2233');
    expect(notification.text).toContain('Consentimiento: Aceptado (versión 0.1)');
    expect(notification.text).toContain('Origen: web:/unete');
    expect(notification.text).toContain('Recibida: 2026-12-13T10:00:00.000Z');
    expect(notification.text).toContain('Traza: req-1');
  });

  it('escapa el HTML que escribió el visitante', () => {
    const notification = buildJoinLeadNotification(
      {
        ...data,
        sports: [...data.sports],
        businessName: '<script>alert("x")</script>',
        city: "Río' <b>&</b>",
      },
      { receivedAt },
    );

    expect(notification.html).not.toContain('<script>');
    expect(notification.html).toContain(
      '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;',
    );
    expect(notification.html).toContain('Río&#39; &lt;b&gt;&amp;&lt;/b&gt;');
    // El texto plano conserva el valor original, sin escapar.
    expect(notification.text).toContain('<script>alert("x")</script>');
  });

  it('colapsa saltos de línea en el asunto para no inyectar cabeceras', () => {
    const notification = buildJoinLeadNotification(
      {
        ...data,
        sports: [...data.sports],
        businessName: 'Sede Uno\r\nBcc: otro@ejemplo.com',
      },
      { receivedAt },
    );

    expect(notification.subject).toBe(
      'Nueva solicitud de sede: Sede Uno Bcc: otro@ejemplo.com',
    );
    expect(notification.subject).not.toMatch(/[\r\n]/);
  });

  it('acota el asunto a 160 caracteres', () => {
    const notification = buildJoinLeadNotification(
      { ...data, sports: [...data.sports], businessName: 'A'.repeat(120) },
      { receivedAt },
    );

    expect(notification.subject.length).toBeLessThanOrEqual(160);
  });
});
