import {
  renderPaymentReminderMessage,
} from '@/modules/bookings/payment-reminder-message';

const values = {
  codigo: 'BK-1',
  cancha: 'A',
  sede: 'Norte',
  fecha: 'lunes',
  monto: '$1',
};

describe('renderPaymentReminderMessage', () => {
  it('usa la plantilla por defecto cuando la entrada está vacía', () => {
    const out = renderPaymentReminderMessage(undefined, values);
    expect(out).toContain('BK-1');
    expect(out).toContain('Norte');
  });

  it('conserva marcadores desconocidos', () => {
    expect(renderPaymentReminderMessage('{{foo}}', values)).toBe('{{foo}}');
  });

  it('no sustituye claves que no son propias del mapeo', () => {
    expect(renderPaymentReminderMessage('{{toString}}', values)).toBe('{{toString}}');
  });

  it('intercala marcadores en una sola pasada sin reemplazar dentro de valores', () => {
    const out = renderPaymentReminderMessage('{{sede}} — {{codigo}}', {
      codigo: 'BK-1',
      cancha: 'A',
      sede: '{{codigo}} no reemplaza',
      fecha: 'lunes',
      monto: '$1',
    });
    expect(out).toBe('{{codigo}} no reemplaza — BK-1');
  });
});