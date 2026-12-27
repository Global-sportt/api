import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import {
  AUTHORIZE_METADATA_KEY,
  type AuthorizeMetadata,
} from '@/common/authz/authorize.decorator';
import { IS_PUBLIC_KEY } from '@/common/decorators/public.decorator';
import {
  EventosPlayerController,
} from '@/modules/eventos/eventos-player.controller';
import {
  PublicEventosController,
} from '@/modules/eventos/public-events.controller';
import type {
  PublicEventsService,
} from '@/modules/eventos/public-events.service';
import { CITY } from './mocks/event-fixtures';


function buildController() {
  const events = {
    listPublic: jest.fn().mockResolvedValue({
      items: [],
      page: 1,
      pageSize: 12,
      total: 0,
      totalPages: 0,
    }),
    getPublic: jest.fn().mockResolvedValue({ id: 'event-1' }),
  };
  const controller = new PublicEventosController(
    events as unknown as PublicEventsService,
  );
  return { controller, events };
}

describe('PublicEventosController', () => {
  it('monta la vitrina en /public/events sin exigir token', () => {
    expect(Reflect.getMetadata(PATH_METADATA, PublicEventosController)).toBe(
      'public/events',
    );
  });

  it.each([
    { method: 'list', path: '/' },
    { method: 'get', path: ':id' },
  ] as const)('$method es GET público en $path', ({ method, path }) => {
    const handler = PublicEventosController.prototype[method];

    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(path);
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(
      RequestMethod.GET,
    );
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).toBe(true);
    expect(Reflect.getMetadata(AUTHORIZE_METADATA_KEY, handler)).toBeUndefined();
  });

  it('delega el listado en el servicio con los filtros recibidos', async () => {
    const { controller, events } = buildController();
    const query = { city: CITY, sport: 'futbol', page: 2, pageSize: 12 };

    await controller.list(query);

    expect(events.listPublic).toHaveBeenCalledWith(query);
  });

  it('delega el detalle en el servicio', async () => {
    const { controller, events } = buildController();

    await controller.get('event-1');

    expect(events.getPublic).toHaveBeenCalledWith('event-1');
  });

  /**
   * Contrato de aislamiento: la vitrina es la única ruta anónima del bloque.
   * Inscribirse sigue exigiendo sesión y permiso, así que el catálogo público
   * no abre inscripciones.
   */
  it('no abre la inscripción: el registro del jugador sigue exigiendo sesión', () => {
    const register = EventosPlayerController.prototype.registerIndividual;
    const authorize = Reflect.getMetadata(
      AUTHORIZE_METADATA_KEY,
      register,
    ) as AuthorizeMetadata | undefined;

    expect(Reflect.getMetadata(IS_PUBLIC_KEY, register)).toBeUndefined();
    expect(authorize).toMatchObject({
      resourceKind: 'eventos',
      action: 'register',
      permission: 'eventos:register',
    });
  });
});
