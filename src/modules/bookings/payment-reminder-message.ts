export const DEFAULT_PAYMENT_REMINDER_TEMPLATE = `Hola, tienes pendiente el pago de tu reserva {{codigo}} en {{cancha}} ({{sede}}), {{fecha}}. Total: {{monto}}. Ingresa a la app para completar el pago.`;

export const PAYMENT_REMINDER_MESSAGE_MAX_LEN = 500;

export type PaymentReminderPlaceholders = {
  codigo: string;
  cancha: string;
  sede: string;
  fecha: string;
  monto: string;
};

export function renderPaymentReminderMessage(
  template: string | null | undefined,
  values: PaymentReminderPlaceholders,
): string {
  const source = template?.trim() || DEFAULT_PAYMENT_REMINDER_TEMPLATE;
  return source
    .replaceAll('{{codigo}}', values.codigo)
    .replaceAll('{{cancha}}', values.cancha)
    .replaceAll('{{sede}}', values.sede)
    .replaceAll('{{fecha}}', values.fecha)
    .replaceAll('{{monto}}', values.monto);
}