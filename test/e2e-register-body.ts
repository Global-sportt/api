import { ProfileSex } from '@prisma/client';

const usedNationalIds = new Set<string>();
let nationalIdSequence = 0;

export function nextE2eNationalId(seed: string): string {
  let attempt = 0;
  while (attempt < 20) {
    nationalIdSequence += 1;
    const base =
      Math.abs(
        Array.from(`${seed}-${attempt}-${nationalIdSequence}`).reduce(
          (acc, char) => (acc * 31 + char.charCodeAt(0)) % 9_000_000_000,
          7,
        ),
      ) % 9_000_000_000;
    const id = String(1_000_000_000 + base).slice(0, 10);
    if (!usedNationalIds.has(id)) {
      usedNationalIds.add(id);
      return id;
    }
    attempt += 1;
  }
  throw new Error('No se pudo generar una cédula e2e única.');
}

export function buildE2eRegisterBody(
  email: string,
  password: string,
  label: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const safeLabel = label.replace(/[^a-zA-Z0-9áéíóúñÁÉÍÓÚÑ\s-]/g, '').trim();
  return {
    email,
    password,
    firstName: 'E2E',
    lastName: safeLabel.split(/\s+/).slice(-2).join(' ') || 'Usuario',
    nationalId: nextE2eNationalId(`${email}-${label}`),
    residenceAddress: 'Calle 1 #2-3',
    residenceCity: 'Bogotá',
    residenceCountry: 'CO',
    residenceCityCode: '11001',
    birthDate: '1992-03-15',
    sex: ProfileSex.masculino,
    ...overrides,
  };
}