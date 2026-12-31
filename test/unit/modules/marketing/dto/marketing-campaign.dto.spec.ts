import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  CreateMarketingCampaignDto,
  UpdateMarketingCampaignDto,
} from '@/modules/marketing/dto/marketing-campaign.dto';

const validBody = {
  title: 'Torneo de fin de semana',
  message: 'Inscribe tu equipo en la app.',
  bannerUrl: 'https://cdn.example.test/marketing/banners/banner.jpg',
};

async function errorsOf(
  type: typeof CreateMarketingCampaignDto | typeof UpdateMarketingCampaignDto,
  body: Record<string, unknown>,
): Promise<string[]> {
  const dto = plainToInstance(type, body);
  return (await validate(dto)).map((error) => error.property);
}

describe('MarketingCampaignDto', () => {
  it('acepta título y mensaje con espacios simples', async () => {
    expect(await errorsOf(CreateMarketingCampaignDto, validBody)).toEqual([]);
  });

  it('rechaza saltos de línea, tabuladores y más de 4 espacios seguidos', async () => {
    for (const invalid of [
      'Torneo de\nfin de semana',
      'Torneo de\rfin de semana',
      'Torneo\tde fin de semana',
      'Torneo     de fin de semana',
      'Torneo de\u2028fin de semana',
      'Torneo de\u2029fin de semana',
      'Torneo de\u0085fin de semana',
      'Torneo de\u000bfin de semana',
      'Torneo de\u000cfin de semana',
    ]) {
      expect(await errorsOf(CreateMarketingCampaignDto, { ...validBody, title: invalid })).toEqual([
        'title',
      ]);
      expect(
        await errorsOf(CreateMarketingCampaignDto, {
          ...validBody,
          message: `${invalid} con texto suficiente`,
        }),
      ).toEqual(['message']);
    }
  });

  it('rechaza cinco espacios seguidos después de un separador Unicode', async () => {
    for (const separator of ['\u2028', '\u2029']) {
      // El lookahead de espacios debe ver la cadena completa aunque el
      // separador no sea atravesado por `.`.
      expect(
        await errorsOf(CreateMarketingCampaignDto, {
          ...validBody,
          title: `Torneo${separator}     fin de semana`,
        }),
      ).toEqual(['title']);
      expect(
        await errorsOf(CreateMarketingCampaignDto, {
          ...validBody,
          message: `Inscribe${separator}     tu equipo en la app.`,
        }),
      ).toEqual(['message']);
      expect(
        await errorsOf(UpdateMarketingCampaignDto, {
          title: `Torneo${separator}     fin de semana`,
        }),
      ).toEqual(['title']);
    }
  });

  it('un PATCH con null explícito se rechaza con 400 en vez de fallar al editar', async () => {
    expect(await errorsOf(UpdateMarketingCampaignDto, { title: null })).toEqual([
      'title',
    ]);
    expect(await errorsOf(UpdateMarketingCampaignDto, { message: null })).toEqual([
      'message',
    ]);
    expect(await errorsOf(UpdateMarketingCampaignDto, { bannerUrl: null })).toEqual([
      'bannerUrl',
    ]);
  });

  it('un PATCH vacío o con campos válidos es válido', async () => {
    expect(await errorsOf(UpdateMarketingCampaignDto, {})).toEqual([]);
    expect(
      await errorsOf(UpdateMarketingCampaignDto, {
        title: 'Torneo de fin de semana',
        message: 'Inscribe tu equipo en la app.',
        bannerUrl: validBody.bannerUrl,
      }),
    ).toEqual([]);
  });
});
