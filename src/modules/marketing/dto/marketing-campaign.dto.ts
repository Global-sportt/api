import { Transform } from 'class-transformer';
import {
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

const TITLE_MESSAGE = 'title debe tener entre 3 y 80 caracteres.';
const TEXT_MESSAGE = 'message debe tener entre 10 y 800 caracteres.';
const BANNER_MESSAGE =
  'bannerUrl debe ser una URL https del banner subido a la plataforma.';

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
  title!: string;

  @Transform(trim)
  @IsString({ message: TEXT_MESSAGE })
  @Length(10, 800, { message: TEXT_MESSAGE })
  message!: string;

  @Transform(trim)
  @IsString({ message: BANNER_MESSAGE })
  @MaxLength(500, { message: 'bannerUrl no puede superar 500 caracteres.' })
  @Matches(/^https:\/\/[^\s]+$/i, { message: BANNER_MESSAGE })
  bannerUrl!: string;
}

/** Edición de una campaña en borrador: solo los campos enviados. */
export class UpdateMarketingCampaignDto {
  @ApiPropertyOptional({ minLength: 3, maxLength: 80 })
  @IsOptional()
  @Transform(trim)
  @IsString({ message: TITLE_MESSAGE })
  @Length(3, 80, { message: TITLE_MESSAGE })
  title?: string;

  @ApiPropertyOptional({ minLength: 10, maxLength: 800 })
  @IsOptional()
  @Transform(trim)
  @IsString({ message: TEXT_MESSAGE })
  @Length(10, 800, { message: TEXT_MESSAGE })
  message?: string;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @Transform(trim)
  @IsString({ message: BANNER_MESSAGE })
  @MaxLength(500, { message: 'bannerUrl no puede superar 500 caracteres.' })
  @Matches(/^https:\/\/[^\s]+$/i, { message: BANNER_MESSAGE })
  bannerUrl?: string;
}
