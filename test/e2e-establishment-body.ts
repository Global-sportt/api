/** Campos de contacto y deporte exigidos por POST /admin/establishments. */
export const E2E_ESTABLISHMENT_ONBOARDING = {
  address: 'Calle 100 #10-20',
  city: 'Bogotá',
  contactEmail: 'contacto@sede-e2e.example',
  contactPhone: '+57 601 555 0101',
  sport: 'futbol',
} as const;

export function withE2eEstablishmentOnboarding(
  body: Record<string, unknown>,
): Record<string, unknown> {
  return { ...E2E_ESTABLISHMENT_ONBOARDING, ...body };
}