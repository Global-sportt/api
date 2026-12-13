import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';

/** Marca como leídos los mensajes del otro lado hasta `lastMessageId`. */
export class MarkChatReadDto {
  @ApiProperty({ description: 'Último mensaje visible del hilo.' })
  @IsUUID()
  lastMessageId!: string;
}
