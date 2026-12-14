import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Authorize } from '@/common/authz/authorize.decorator';
import { AuthorizationGuard } from '@/common/authz/authorization.guard';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { TenantGuard } from '@/common/guards/tenant.guard';
import type { AuthenticatedPrincipal } from '@/common/types/express';
import { ChatService } from './chat.service';
import { ListChatThreadsQueryDto } from './dto/list-chat-threads-query.dto';
import { MarkChatReadDto } from './dto/mark-chat-read.dto';
import { SendChatMessageDto } from './dto/send-chat-message.dto';

/**
 * Chat del cliente con una sede (hilo general).
 *
 * No lleva `TenantGuard`: el cliente autenticado no tiene membresía en la sede.
 * La frontera es el `playerId` del token, que el servicio aplica en cada
 * consulta; el PDP solo exige `chat:read`/`chat:send` con alcance `own`.
 */
@ApiTags('chat', 'Portal web', 'App móvil')
@ApiBearerAuth()
@Controller('establishments/:establishmentId/chat/thread')
@UseGuards(AuthorizationGuard)
export class ClientChatThreadController {
  constructor(private readonly chat: ChatService) {}

  @Get()
  @Authorize('chat', 'read')
  @ApiOperation({
    summary: 'Mi conversación general con la sede',
    description:
      'Devuelve siempre un hilo, aunque esté vacío (`id: null` hasta el primer mensaje). Incluye el contexto de la última reserva del cliente en la sede y los 100 mensajes más recientes en orden ascendente. Nunca crea mensajes ni notifica.',
  })
  @ApiOkResponse({ description: 'Hilo general del cliente con la sede.' })
  @ApiNotFoundResponse({ description: 'La sede no existe.' })
  getThread(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
  ) {
    return this.chat.getGeneralThreadForClient(user.userId, establishmentId);
  }

  @Post('messages')
  @Authorize('chat', 'send')
  @ApiOperation({
    summary: 'Enviar un mensaje a la sede',
    description:
      'El primer mensaje crea el hilo general. Un hilo en solo lectura responde 409 CHAT_THREAD_READ_ONLY. El `senderRole` enviado se ignora.',
  })
  @ApiCreatedResponse({ description: 'Mensaje creado.' })
  send(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Body() dto: SendChatMessageDto,
  ) {
    return this.chat.sendGeneralMessageForClient(
      user.userId,
      establishmentId,
      dto.body,
    );
  }

  @Post('read')
  @HttpCode(200)
  @Authorize('chat', 'read')
  @ApiOperation({
    summary: 'Marcar leídos los mensajes de la sede',
    description:
      'Marca los mensajes de la sede hasta `lastMessageId`, incluido. Idempotente y permitido aunque el hilo esté en solo lectura.',
  })
  @ApiOkResponse({ description: 'Recibo de lectura.' })
  @ApiNotFoundResponse({ description: 'El mensaje no pertenece al hilo.' })
  markRead(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Body() dto: MarkChatReadDto,
  ) {
    return this.chat.markGeneralThreadReadForClient(
      user.userId,
      establishmentId,
      dto.lastMessageId,
    );
  }
}

/**
 * Chat del cliente en el contexto de una reserva propia.
 *
 * El hilo es único por reserva y no se mezcla con el general. Se crea con el
 * primer mensaje; consultarlo no lo crea.
 */
@ApiTags('chat', 'Portal web', 'App móvil')
@ApiBearerAuth()
@Controller('me/bookings/:bookingId/chat')
@UseGuards(AuthorizationGuard)
export class ClientBookingChatController {
  constructor(private readonly chat: ChatService) {}

  @Get()
  @Authorize('chat', 'read')
  @ApiOperation({
    summary: 'Conversación de una reserva propia',
    description:
      'Hilo de la reserva, vacío (`id: null`) hasta el primer mensaje. Una reserva ajena o de otra sede responde 404.',
  })
  @ApiOkResponse({ description: 'Hilo de la reserva.' })
  getThread(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('bookingId', new ParseUUIDPipe()) bookingId: string,
  ) {
    return this.chat.getBookingThreadForClient(user.userId, bookingId);
  }

  @Post('messages')
  @Authorize('chat', 'send')
  @ApiOperation({
    summary: 'Enviar un mensaje en una reserva propia',
    description:
      'Crea el hilo de la reserva si no existe. Finalizada, cancelada, expirada o no-show responde 409 CHAT_THREAD_READ_ONLY.',
  })
  @ApiCreatedResponse({ description: 'Mensaje creado.' })
  send(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('bookingId', new ParseUUIDPipe()) bookingId: string,
    @Body() dto: SendChatMessageDto,
  ) {
    return this.chat.sendBookingMessageForClient(
      user.userId,
      bookingId,
      dto.body,
    );
  }

  @Post('read')
  @HttpCode(200)
  @Authorize('chat', 'read')
  @ApiOperation({
    summary: 'Marcar leídos los mensajes de la reserva',
    description: 'Idempotente; funciona aunque la reserva esté cerrada.',
  })
  @ApiOkResponse({ description: 'Recibo de lectura.' })
  markRead(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('bookingId', new ParseUUIDPipe()) bookingId: string,
    @Body() dto: MarkChatReadDto,
  ) {
    return this.chat.markBookingThreadReadForClient(
      user.userId,
      bookingId,
      dto.lastMessageId,
    );
  }
}

/** Bandeja de chat de la sede (hilo general por cliente). */
@ApiTags('chat', 'Portal web')
@ApiBearerAuth()
@Controller('establishments/:establishmentId/chat/threads')
@UseGuards(TenantGuard, AuthorizationGuard)
export class EstablishmentChatController {
  constructor(private readonly chat: ChatService) {}

  @Get()
  @Authorize('chat', 'read')
  @ApiOperation({
    summary: 'Bandeja de conversaciones de la sede',
    description:
      'Hilos generales por cliente, ordenados por actividad. `filter=pending` devuelve solo los que esperan respuesta (último mensaje del cliente). Un hilo de otra sede nunca se lista.',
  })
  @ApiOkResponse({ description: 'Bandeja de la sede.' })
  list(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Query() query: ListChatThreadsQueryDto,
  ) {
    return this.chat.listThreadsForEstablishment(
      user.userId,
      establishmentId,
      query.filter ?? 'pending',
      query.limit,
    );
  }

  @Get(':threadId')
  @Authorize('chat', 'read')
  @ApiOperation({ summary: 'Detalle de una conversación de la sede' })
  @ApiOkResponse({ description: 'Hilo con mensajes.' })
  @ApiNotFoundResponse({
    description: 'El hilo no existe o es de otra sede.',
  })
  detail(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Param('threadId', new ParseUUIDPipe()) threadId: string,
  ) {
    return this.chat.getThreadForEstablishment(
      user.userId,
      establishmentId,
      threadId,
    );
  }

  @Post(':threadId/messages')
  @Authorize('chat', 'send')
  @ApiOperation({
    summary: 'Responder en una conversación de la sede',
    description:
      'En el hilo general responde cualquier miembro activo. En un hilo de reserva solo el responsable de la reserva o el dueño; el resto recibe 403 CHAT_SEND_FORBIDDEN. Un hilo cerrado responde 409 CHAT_THREAD_READ_ONLY.',
  })
  @ApiCreatedResponse({ description: 'Mensaje creado.' })
  reply(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Param('threadId', new ParseUUIDPipe()) threadId: string,
    @Body() dto: SendChatMessageDto,
  ) {
    return this.chat.sendReplyForEstablishment(
      user.userId,
      establishmentId,
      threadId,
      dto.body,
    );
  }

  @Post(':threadId/read')
  @HttpCode(200)
  @Authorize('chat', 'read')
  @ApiOperation({ summary: 'Marcar leída una conversación de la sede' })
  @ApiOkResponse({ description: 'Recibo de lectura.' })
  markRead(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Param('threadId', new ParseUUIDPipe()) threadId: string,
    @Body() dto: MarkChatReadDto,
  ) {
    return this.chat.markThreadReadForEstablishment(
      user.userId,
      establishmentId,
      threadId,
      dto.lastMessageId,
    );
  }
}

/**
 * Chat de una reserva visto por la sede.
 *
 * El personal consulta (`chat:read`); responder exige `chat:send` **y** ser el
 * responsable de la reserva o el dueño. El personal no responsable recibe 403
 * al enviar, no un 404: el hilo de su sede sí puede verlo.
 */
@ApiTags('chat', 'Portal web')
@ApiBearerAuth()
@Controller('establishments/:establishmentId/bookings/:bookingId/chat')
@UseGuards(TenantGuard, AuthorizationGuard)
export class EstablishmentBookingChatController {
  constructor(private readonly chat: ChatService) {}

  @Get()
  @Authorize('chat', 'read')
  @ApiOperation({
    summary: 'Conversación de una reserva (sede)',
    description:
      'Hilo único de la reserva, vacío (`id: null`) hasta el primer mensaje. Visible para todo el personal de la sede.',
  })
  @ApiOkResponse({ description: 'Hilo de la reserva.' })
  getThread(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Param('bookingId', new ParseUUIDPipe()) bookingId: string,
  ) {
    return this.chat.getBookingThreadForEstablishment(
      user.userId,
      establishmentId,
      bookingId,
    );
  }

  @Post('messages')
  @Authorize('chat', 'send')
  @ApiOperation({
    summary: 'Responder en la conversación de una reserva',
    description:
      'Solo el responsable de la reserva o el dueño. Un hilo cerrado responde 409.',
  })
  @ApiCreatedResponse({ description: 'Mensaje creado.' })
  reply(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Param('bookingId', new ParseUUIDPipe()) bookingId: string,
    @Body() dto: SendChatMessageDto,
  ) {
    return this.chat.sendBookingReplyForEstablishment(
      user.userId,
      establishmentId,
      bookingId,
      dto.body,
    );
  }

  @Post('read')
  @HttpCode(200)
  @Authorize('chat', 'read')
  @ApiOperation({ summary: 'Marcar leída la conversación de una reserva' })
  @ApiOkResponse({ description: 'Recibo de lectura.' })
  markRead(
    @CurrentUser() user: AuthenticatedPrincipal,
    @Param('establishmentId', new ParseUUIDPipe()) establishmentId: string,
    @Param('bookingId', new ParseUUIDPipe()) bookingId: string,
    @Body() dto: MarkChatReadDto,
  ) {
    return this.chat.markBookingThreadReadForEstablishment(
      user.userId,
      establishmentId,
      bookingId,
      dto.lastMessageId,
    );
  }
}
