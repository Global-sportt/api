export const DEFAULT_PAYMENT_REMINDER_TEMPLATE = `Hola, tienes pendiente el pago de tu reserva {{codigo}} en {{cancha}} ({{sede}}), {{fecha}}. Total: {{monto}}. Ingresa a la app para completar el pago.`;

export const PAYMENT_REMINDER_MESSAGE_MAX_LEN = 500;

export type PaymentReminderPlaceholders = {
  codigo: string;
  cancha: string;
  sede: string;
  fecha: string;
  monto: string;
};

const PLACEHOLDER_KEYS: Record<string, keyof PaymentReminderPlaceholders> = {
  codigo: 'codigo',
  cancha: 'cancha',
  sede: 'sede',
  fecha: 'fecha',
  monto: 'monto',
};

export function renderPaymentReminderMessage(
  template: string | null | undefined,
  values: PaymentReminderPlaceholders,
): string {
  const source = template?.trim() || DEFAULT_PAYMENT_REMINDER_TEMPLATE;
  return source.replace(/\{\{(\w+)\}\}/g, (match, key: string) => {
    if (!Object.hasOwn(PLACEHOLDER_KEYS, key)) {
      return match;
    }
    return values[PLACEHOLDER_KEYS[key as keyof typeof PLACEHOLDER_KEYS]];
  });
}