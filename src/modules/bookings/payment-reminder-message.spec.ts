import { renderPaymentReminderMessage } from './payment-reminder-message';

describe('renderPaymentReminderMessage', () => {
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