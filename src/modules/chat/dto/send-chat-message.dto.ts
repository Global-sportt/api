import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { CHAT_MESSAGE_MAX_LENGTH } from '../chat.constants';

/** Cuerpo de un mensaje de chat (mismo DTO para cliente y sede). */
export class SendChatMessageDto {
  @ApiProperty({
    description: 'Texto plano del mensaje, recortado en extremos.',
    minLength: 1,
    maxLength: CHAT_MESSAGE_MAX_LENGTH,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(CHAT_MESSAGE_MAX_LENGTH)
  body!: string;

  /**
   * Campo aceptado y **ignorado**: el rol del autor lo decide el servidor a
   * partir del lado del hilo que escribe. Se declara para que el portal pueda
   * enviarlo sin recibir un 400 por campo desconocido.
   */
  @ApiPropertyOptional({ description: 'Ignorado por la API.' })
  @IsOptional()
  @IsString()
  senderRole?: string;
}
