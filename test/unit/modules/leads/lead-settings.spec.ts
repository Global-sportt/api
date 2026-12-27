import { readLeadSettings } from '@/modules/leads/lead-settings';
import { COMMERCIAL_EMAIL, SALES_INBOX_EMAIL } from './mocks/lead-fixtures';


function env(overrides: Record<string, string | undefined> = {}) {
  return {
    LEADS_NOTIFY_TO: undefined,
    LEADS_CONSENT_VERSION: '0.1',
    ...overrides,
  };
}

describe('readLeadSettings', () => {
  it('sin destinatario devuelve una lista vacía', () => {
    expect(readLeadSettings(env()).recipients).toEqual([]);
    expect(readLeadSettings(env({ LEADS_NOTIFY_TO: '   ' })).recipients).toEqual(
      [],
    );
  });

  it('separa por coma, recorta, normaliza y quita duplicados', () => {
    const settings = readLeadSettings(
      env({
        LEADS_NOTIFY_TO: ' Sedes@GlobalSport.co , comercial@globalsport.co,,SEDES@globalsport.co ',
      }),
    );

    expect(settings.recipients).toEqual([
      SALES_INBOX_EMAIL,
      COMMERCIAL_EMAIL,
    ]);
  });

  it('expone la versión de consentimiento vigente', () => {
    expect(
      readLeadSettings(env({ LEADS_CONSENT_VERSION: '1.0' })).consentVersion,
    ).toBe('1.0');
  });
});
