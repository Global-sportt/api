import { Transform, Type } from 'class-transformer';
import {
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/** Recorta y mapea vacío a `null`: en la audiencia, nulo es "sin filtro". */
const trimNullable = ({ value }: { value: unknown }) => {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
};

const TITLE_MESSAGE = 'title debe tener entre 3 y 80 caracteres.';
const TEXT_MESSAGE = 'message debe tener entre 10 y 800 caracteres.';
const BANNER_MESSAGE =
  'bannerUrl debe ser una URL https del banner subido a la plataforma.';

const MIN_AGE = 13;
const MAX_AGE = 100;
const CITY_CODE_MESSAGE =
  'cityCode debe ser un código DIVIPOLA de 5 dígitos.';

/**
 * Parámetros de texto de la plantilla de WhatsApp: la Cloud API rechaza saltos
 * de línea, tabuladores y más de cuatro espacios seguidos.
 *
 * La comprobación de espacios usa `[\s\S]` (no `.`) para recorrer toda la
 * cadena, incluidos U+2028 y U+2029; esos separadores y los demás saltos de
 * línea también se rechazan en la clase negada.
 */
const TEMPLATE_TEXT_PATTERN =
  /^(?![\s\S]* {5,})[^\n\r\t\v\f\u0085\u2028\u2029]*$/;
const TEMPLATE_TEXT_MESSAGE =
  'no puede tener saltos de línea, tabuladores ni más de 4 espacios seguidos.';

/**
 * Audiencia de la campaña: ciudad (DIVIPOLA) y rango de edad, ambos opcionales.
 *
 * - Sin ciudad ni edades: todos los clientes registrados.
 * - Solo `cityCode`: los clientes de esa ciudad.
 * - `cityCode` y edades: esa ciudad y el rango.
 * - Solo edades: todos los clientes del rango.
 *
 * `null` (o vacío) limpia el filtro; el rango admite un solo extremo.
 */
export class MarketingAudienceDto {
  @ApiPropertyOptional({
    example: '05001',
    nullable: true,
    description: 'Código DIVIPOLA de la ciudad. Vacío = todas las ciudades.',
  })
  @IsOptional()
  @Transform(trimNullable)
  @IsString({ message: CITY_CODE_MESSAGE })
  @Matches(/^\d{5}$/, { message: CITY_CODE_MESSAGE })
  cityCode?: string | null;

  @ApiPropertyOptional({
    example: 18,
    minimum: MIN_AGE,
    maximum: MAX_AGE,
    nullable: true,
    description: 'Edad mínima inclusiva. Vacío = sin mínimo.',
  })
  @IsOptional()
  @Transform(trimNullable)
  @IsInt({ message: `minAge debe ser un entero entre ${MIN_AGE} y ${MAX_AGE}.` })
  @Min(MIN_AGE, { message: `minAge debe ser un entero entre ${MIN_AGE} y ${MAX_AGE}.` })
  @Max(MAX_AGE, { message: `minAge debe ser un entero entre ${MIN_AGE} y ${MAX_AGE}.` })
  minAge?: number | null;

  @ApiPropertyOptional({
    example: 30,
    minimum: MIN_AGE,
    maximum: MAX_AGE,
    nullable: true,
    description: 'Edad máxima inclusiva. Vacío = sin máximo.',
  })
  @IsOptional()
  @Transform(trimNullable)
  @IsInt({ message: `maxAge debe ser un entero entre ${MIN_AGE} y ${MAX_AGE}.` })
  @Min(MIN_AGE, { message: `maxAge debe ser un entero entre ${MIN_AGE} y ${MAX_AGE}.` })
  @Max(MAX_AGE, { message: `maxAge debe ser un entero entre ${MIN_AGE} y ${MAX_AGE}.` })
  maxAge?: number | null;
}

/**
 * Plantilla de la campaña de Marketing: título, mensaje y banner.
 *
 * Son las variables de la plantilla aprobada de WhatsApp: el banner es la
 * cabecera de imagen y el título y el mensaje son `{{1}}` y `{{2}}` del cuerpo.
 */
export class CreateMarketingCampaignDto {
  @Transform(trim)
  @IsString({ message: TITLE_MESSAGE })
  @Length(3, 80, { message: TITLE_MESSAGE })
  @Matches(TEMPLATE_TEXT_PATTERN, { message: `title ${TEMPLATE_TEXT_MESSAGE}` })
  title!: string;

  @Transform(trim)
  @IsString({ message: TEXT_MESSAGE })
  @Length(10, 800, { message: TEXT_MESSAGE })
  @Matches(TEMPLATE_TEXT_PATTERN, { message: `message ${TEMPLATE_TEXT_MESSAGE}` })
  message!: string;

  @Transform(trim)
  @IsString({ message: BANNER_MESSAGE })
  @MaxLength(500, { message: 'bannerUrl no puede superar 500 caracteres.' })
  @Matches(/^https:\/\/[^\s]+$/i, { message: BANNER_MESSAGE })
  bannerUrl!: string;

  @ApiPropertyOptional({
    type: () => MarketingAudienceDto,
    description:
      'Audiencia del envío: sin ciudad ni edades llega a todos los clientes.',
  })
  @IsOptional()
  @IsObject({ message: 'audience debe ser un objeto con cityCode, minAge o maxAge.' })
  @ValidateNested()
  @Type(() => MarketingAudienceDto)
  audience?: MarketingAudienceDto;
}

/** Edición de una campaña en borrador: solo los campos enviados. */
export class UpdateMarketingCampaignDto {
  @ApiPropertyOptional({ minLength: 3, maxLength: 80 })
  @ValidateIf((_, value) => value !== undefined)
  @Transform(trim)
  @IsString({ message: TITLE_MESSAGE })
  @Length(3, 80, { message: TITLE_MESSAGE })
  @Matches(TEMPLATE_TEXT_PATTERN, { message: `title ${TEMPLATE_TEXT_MESSAGE}` })
  title?: string;

  @ApiPropertyOptional({ minLength: 10, maxLength: 800 })
  @ValidateIf((_, value) => value !== undefined)
  @Transform(trim)
  @IsString({ message: TEXT_MESSAGE })
  @Length(10, 800, { message: TEXT_MESSAGE })
  @Matches(TEMPLATE_TEXT_PATTERN, { message: `message ${TEMPLATE_TEXT_MESSAGE}` })
  message?: string;

  @ApiPropertyOptional({ maxLength: 500 })
  @ValidateIf((_, value) => value !== undefined)
  @Transform(trim)
  @IsString({ message: BANNER_MESSAGE })
  @MaxLength(500, { message: 'bannerUrl no puede superar 500 caracteres.' })
  @Matches(/^https:\/\/[^\s]+$/i, { message: BANNER_MESSAGE })
  bannerUrl?: string;

  @ApiPropertyOptional({
    type: () => MarketingAudienceDto,
    description:
      'Reemplaza la audiencia completa: ciudad y rango de edad; nulo limpia el filtro.',
  })
  @IsOptional()
  @IsObject({ message: 'audience debe ser un objeto con cityCode, minAge o maxAge.' })
  @ValidateNested()
  @Type(() => MarketingAudienceDto)
  audience?: MarketingAudienceDto;
}

/**
 * Envío de una campaña. La audiencia es opcional: si viene, se guarda en la
 * campaña y se usa para ese envío; si se omite, se usa la guardada.
 */
export class SendMarketingCampaignDto {
  @ApiPropertyOptional({
    type: () => MarketingAudienceDto,
    description:
      'Audiencia con la que se envía; si se omite se usa la guardada en la campaña. Sin ciudad ni edades: todos los clientes.',
  })
  @IsOptional()
  @IsObject({ message: 'audience debe ser un objeto con cityCode, minAge o maxAge.' })
  @ValidateNested()
  @Type(() => MarketingAudienceDto)
  audience?: MarketingAudienceDto;
}

/** Consulta cuántos clientes recibirían la campaña con la audiencia indicada. */
export class PreviewMarketingAudienceDto {
  @ApiPropertyOptional({
    type: () => MarketingAudienceDto,
    description:
      'Audiencia a medir; si se omite se cuentan todos los clientes registrados.',
  })
  @IsOptional()
  @IsObject({ message: 'audience debe ser un objeto con cityCode, minAge o maxAge.' })
  @ValidateNested()
  @Type(() => MarketingAudienceDto)
  audience?: MarketingAudienceDto;
}
