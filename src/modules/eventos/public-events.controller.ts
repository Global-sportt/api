import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import {
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Public } from '@/common/decorators/public.decorator';
import {
  ListPublicEventsQueryDto,
  PublicEventDto,
  PublicEventPageDto,
} from './dto/public-event.dto';
import {
  PublicEventsService,
  type PublicEvent,
  type PublicEventPage,
} from './public-events.service';

/**
 * Vitrina pública de eventos deportivos.
 *
 * La consumen la landing y el portal sin sesión, así que es `@Public()`: no lee
 * token ni exige membresía. La visibilidad la decide el servicio (competencia
 * publicada y pública, sede activa con la capacidad `eventos.gestionar`) y la
 * respuesta nunca incluye costos, reglas ni datos de contacto de la sede.
 *
 * El listado no abre inscripciones: es solo lectura. Las rutas de inscripción
 * siguen exigiendo sesión, igual que las convocatorias.
 */
@ApiTags('eventos', 'Portal web')
@Controller('public/events')
export class PublicEventosController {
  constructor(private readonly events: PublicEventsService) {}

  /**
   * Catálogo paginado. `city` y `sport` filtran la página y la respuesta
   * completa (`total` cuenta solo los eventos que cumplen el filtro).
   */
  @Public()
  @Get()
  @ApiOperation({
    summary: 'Catálogo público de eventos deportivos',
    description:
      'No requiere autenticación. Solo competencias publicadas y públicas de sedes activas cuyo plan incluye `eventos.gestionar`. Filtros de ciudad (`city`) y deporte (`sport`, por nombre o código), paginado con `page` y `pageSize` (máximo 48). Ordenado por fecha de inicio y nombre; `remainingSlots` es `null` cuando no hay cupos declarados.',
  })
  @ApiOkResponse({
    type: PublicEventPageDto,
    description: 'Página del catálogo público.',
  })
  @ApiResponse({
    status: 400,
    description: 'Filtros o paginación inválidos.',
  })
  list(@Query() query: ListPublicEventsQueryDto): Promise<PublicEventPage> {
    return this.events.listPublic(query);
  }

  /**
   * Detalle con el mismo item que la página. Un identificador inexistente,
   * privado, en borrador o de sede no activa responde el mismo 404: la ruta
   * anónima no revela el motivo.
   */
  @Public()
  @Get(':id')
  @ApiOperation({
    summary: 'Consultar un evento público',
    description:
      'No requiere autenticación. Devuelve el mismo item del catálogo. Responde 404 tanto si el evento no existe como si no es visible al público.',
  })
  @ApiOkResponse({ type: PublicEventDto, description: 'Evento público.' })
  @ApiNotFoundResponse({
    description: 'No visible o inexistente.',
  })
  get(@Param('id', new ParseUUIDPipe()) id: string): Promise<PublicEvent> {
    return this.events.getPublic(id);
  }
}
