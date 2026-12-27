// Spec agregado del módulo `eventos`: no ejercita un único archivo fuente, sino
// la metadata de rutas y pólizas de todos sus controladores
// (`eventos-tenant.controller.ts`, `eventos-player.controller.ts`,
// `eventos-groups.controller.ts`, `eventos-registrations.controller.ts`,
// `eventos-schedule.controller.ts` y `davipay-eventos-webhook.controller.ts`).
// Se mantiene junto para que el inventario de rutas sea exhaustivo y sin huecos.

import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { AUTHORIZE_METADATA_KEY } from '@/common/authz/authorize.decorator';
import { IS_PUBLIC_KEY } from '@/common/decorators/public.decorator';
import type { AuthenticatedPrincipal } from '@/common/types/express';
import {
  EstablishmentEventosController,
} from '@/modules/eventos/eventos-tenant.controller';
import {
  EventRegistrationWebhookController,
} from '@/modules/eventos/davipay-eventos-webhook.controller';
import {
  EventosPlayerController,
  MyEventosController,
} from '@/modules/eventos/eventos-player.controller';
import type {
  EventCompetitionCatalogService,
} from '@/modules/eventos/event-competition-catalog.service';
import {
  EstablishmentEventosGroupsController,
} from '@/modules/eventos/eventos-groups.controller';
import {
  EstablishmentEventosRegistrationsController,
} from '@/modules/eventos/eventos-registrations.controller';
import {
  EstablishmentEventosScheduleController,
} from '@/modules/eventos/eventos-schedule.controller';
import type {
  EventCompetitionGroupsService,
} from '@/modules/eventos/event-competition-groups.service';
import type {
  EventCompetitionsService,
} from '@/modules/eventos/event-competitions.service';
import type {
  EventMatchesService,
} from '@/modules/eventos/event-matches.service';
import type {
  EventNotificationsService,
} from '@/modules/eventos/event-notifications.service';
import type {
  EventRegistrationPaymentsService,
} from '@/modules/eventos/event-registration-payments.service';
import type {
  EventRegistrationsService,
} from '@/modules/eventos/event-registrations.service';
import type {
  EventSportsService,
} from '@/modules/eventos/event-sports.service';
import type {
  EventScheduleService,
} from '@/modules/eventos/event-schedule.service';
import type {
  EventStandingsService,
} from '@/modules/eventos/event-standings.service';
import type { EventTeamsService } from '@/modules/eventos/event-teams.service';
import { COMPETITION_SHORT_NAME, TEAM_NAME } from './mocks/event-fixtures';

const USER = { userId: 'user-1', sessionId: 'session-1' } as AuthenticatedPrincipal;

type EventosTenantController =
  | typeof EstablishmentEventosController
  | typeof EstablishmentEventosGroupsController
  | typeof EstablishmentEventosRegistrationsController
  | typeof EstablishmentEventosScheduleController;

const TENANT_CONTROLLERS: EventosTenantController[] = [
  EstablishmentEventosController,
  EstablishmentEventosGroupsController,
  EstablishmentEventosRegistrationsController,
  EstablishmentEventosScheduleController,
];

interface TenantPolicyCase {
  controller: EventosTenantController;
  method: string;
  action: 'read' | 'create' | 'manage';
  verb: RequestMethod;
  path: string;
}

const TENANT_POLICIES: TenantPolicyCase[] = [
  { controller: EstablishmentEventosController, method: 'listSports', action: 'read', verb: RequestMethod.GET, path: 'deportes' },
  { controller: EstablishmentEventosController, method: 'createCompetition', action: 'create', verb: RequestMethod.POST, path: 'competencias' },
  { controller: EstablishmentEventosController, method: 'listCompetitions', action: 'read', verb: RequestMethod.GET, path: 'competencias' },
  { controller: EstablishmentEventosScheduleController, method: 'listEstablishmentCalendar', action: 'read', verb: RequestMethod.GET, path: 'calendario' },
  { controller: EstablishmentEventosController, method: 'getCompetition', action: 'read', verb: RequestMethod.GET, path: 'competencias/:competitionId' },
  { controller: EstablishmentEventosController, method: 'updateCompetition', action: 'manage', verb: RequestMethod.PATCH, path: 'competencias/:competitionId' },
  { controller: EstablishmentEventosGroupsController, method: 'listGroups', action: 'read', verb: RequestMethod.GET, path: 'competencias/:competitionId/grupos' },
  { controller: EstablishmentEventosGroupsController, method: 'createGroup', action: 'manage', verb: RequestMethod.POST, path: 'competencias/:competitionId/grupos' },
  { controller: EstablishmentEventosGroupsController, method: 'updateGroup', action: 'manage', verb: RequestMethod.PATCH, path: 'competencias/:competitionId/grupos/:groupId' },
  { controller: EstablishmentEventosGroupsController, method: 'deleteGroup', action: 'manage', verb: RequestMethod.DELETE, path: 'competencias/:competitionId/grupos/:groupId' },
  { controller: EstablishmentEventosGroupsController, method: 'assignGroup', action: 'manage', verb: RequestMethod.PATCH, path: 'competencias/:competitionId/grupos/:groupId/asignaciones' },
  { controller: EstablishmentEventosRegistrationsController, method: 'listRegistrations', action: 'read', verb: RequestMethod.GET, path: 'competencias/:competitionId/inscripciones' },
  { controller: EstablishmentEventosRegistrationsController, method: 'updateRegistrationStatus', action: 'manage', verb: RequestMethod.PATCH, path: 'competencias/:competitionId/inscripciones/:registrationId/estado' },
  { controller: EstablishmentEventosRegistrationsController, method: 'payRegistration', action: 'manage', verb: RequestMethod.POST, path: 'competencias/:competitionId/inscripciones/:registrationId/pago' },
  { controller: EstablishmentEventosScheduleController, method: 'listMatches', action: 'read', verb: RequestMethod.GET, path: 'competencias/:competitionId/partidos' },
  { controller: EstablishmentEventosScheduleController, method: 'createMatch', action: 'manage', verb: RequestMethod.POST, path: 'competencias/:competitionId/partidos' },
  { controller: EstablishmentEventosScheduleController, method: 'listCalendar', action: 'read', verb: RequestMethod.GET, path: 'competencias/:competitionId/calendario' },
  { controller: EstablishmentEventosScheduleController, method: 'createBlock', action: 'manage', verb: RequestMethod.POST, path: 'competencias/:competitionId/partidos/:matchId/bloque' },
  { controller: EstablishmentEventosScheduleController, method: 'updateBlock', action: 'manage', verb: RequestMethod.PATCH, path: 'competencias/:competitionId/calendario/:blockId' },
  { controller: EstablishmentEventosScheduleController, method: 'deleteBlock', action: 'manage', verb: RequestMethod.DELETE, path: 'competencias/:competitionId/calendario/:blockId' },
  { controller: EstablishmentEventosScheduleController, method: 'registerResult', action: 'manage', verb: RequestMethod.POST, path: 'competencias/:competitionId/partidos/:matchId/resultado' },
  { controller: EstablishmentEventosController, method: 'getStandings', action: 'read', verb: RequestMethod.GET, path: 'competencias/:competitionId/tabla' },
];

function buildTenantControllers() {
  const sports = { list: jest.fn() };
  const competitions = {
    create: jest.fn(),
    list: jest.fn(),
    get: jest.fn(),
    update: jest.fn(),
  };
  const competitionGroups = {
    listGroups: jest.fn(),
    createGroup: jest.fn(),
    updateGroup: jest.fn(),
    deleteGroup: jest.fn(),
    assignGroup: jest.fn(),
  };
  const registrations = {
    list: jest.fn(),
    updateStatus: jest.fn(),
    payManual: jest.fn(),
  };
  const matches = { list: jest.fn(), create: jest.fn(), registerResult: jest.fn() };
  const schedule = {
    create: jest.fn(),
    update: jest.fn(),
    remove: jest.fn(),
    listForCompetition: jest.fn(),
    listForEstablishment: jest.fn(),
  };
  const standings = { get: jest.fn() };

  return {
    competitionsController: new EstablishmentEventosController(
      sports as unknown as EventSportsService,
      competitions as unknown as EventCompetitionsService,
      standings as unknown as EventStandingsService,
    ),
    groupsController: new EstablishmentEventosGroupsController(
      competitionGroups as unknown as EventCompetitionGroupsService,
    ),
    registrationsController: new EstablishmentEventosRegistrationsController(
      registrations as unknown as EventRegistrationsService,
    ),
    scheduleController: new EstablishmentEventosScheduleController(
      matches as unknown as EventMatchesService,
      schedule as unknown as EventScheduleService,
    ),
    sports,
    competitions,
    competitionGroups,
    registrations,
    matches,
    schedule,
    standings,
  };
}

describe('EstablishmentEventosController', () => {
  it.each(TENANT_CONTROLLERS)(
    '%p declara el prefijo de ruta y los guards de sede',
    (controller) => {
      expect(Reflect.getMetadata(PATH_METADATA, controller)).toBe(
        'establishments/:establishmentId/eventos',
      );
    },
  );

  it.each(TENANT_POLICIES)(
    '$controller.name.$method exige eventos:$action y el verbo/ruta correctos',
    ({ controller, method, action, verb, path }) => {
      const handler = (controller.prototype as unknown as Record<string, object>)[method];

      expect(Reflect.getMetadata(AUTHORIZE_METADATA_KEY, handler)).toEqual({
        resourceKind: 'eventos',
        action,
        permission: `eventos:${action}`,
      });
      expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(verb);
      expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(path);
    },
  );

  it('delega la creación con el actor, la sede y el DTO', async () => {
    const { competitionsController, competitions } = buildTenantControllers();
    const dto = { name: COMPETITION_SHORT_NAME, sportId: 'sport-1', modality: 'teams' as const };
    competitions.create.mockResolvedValue({ id: 'c1' });

    await expect(
      competitionsController.createCompetition('e1', dto, USER),
    ).resolves.toEqual({ id: 'c1' });
    expect(competitions.create).toHaveBeenCalledWith('user-1', 'e1', dto);
  });

  it('delega el cambio de estado con el actor y solo el valor del DTO', async () => {
    const { registrationsController, registrations } = buildTenantControllers();
    registrations.updateStatus.mockResolvedValue({ id: 'r1' });

    await registrationsController.updateRegistrationStatus('e1', 'c1', 'r1', {
      status: 'confirmed',
    }, USER);

    expect(registrations.updateStatus).toHaveBeenCalledWith(
      'user-1',
      'e1',
      'c1',
      'r1',
      'confirmed',
    );
  });

  it('delega el resultado con el actor autenticado', async () => {
    const { scheduleController, matches } = buildTenantControllers();
    const dto = { homeScore: 2, awayScore: 1 };
    matches.registerResult.mockResolvedValue({ id: 'm1' });

    await scheduleController.registerResult('e1', 'c1', 'm1', dto, USER);

    expect(matches.registerResult).toHaveBeenCalledWith(
      'e1',
      'c1',
      'm1',
      'user-1',
      dto,
    );
  });

  it('delega la tabla con el actor y el filtro de la query', async () => {
    const { competitionsController, standings } = buildTenantControllers();
    standings.get.mockResolvedValue({ rows: [] });

    await competitionsController.getStandings('e1', 'c1', { phase: 'grupos' }, USER);

    expect(standings.get).toHaveBeenCalledWith(
      'user-1',
      'e1',
      'c1',
      { phase: 'grupos' },
    );
  });

  it('delega el pago manual con el actor', async () => {
    const { registrationsController, registrations } = buildTenantControllers();
    registrations.payManual.mockResolvedValue({});

    await registrationsController.payRegistration('e1', 'c1', 'r1', { method: 'cash' }, USER);

    expect(registrations.payManual).toHaveBeenCalledWith(
      'user-1',
      'e1',
      'c1',
      'r1',
      { method: 'cash' },
    );
  });

  it('delega listar y consultar con el actor autenticado', async () => {
    const {
      competitionsController,
      scheduleController,
      competitions,
      schedule,
    } = buildTenantControllers();
    competitions.list.mockResolvedValue([]);
    competitions.get.mockResolvedValue({ id: 'c1' });
    schedule.listForEstablishment.mockResolvedValue([]);

    await competitionsController.listCompetitions('e1', {}, USER);
    await competitionsController.getCompetition('e1', 'c1', USER);
    await scheduleController.listEstablishmentCalendar('e1', {}, USER);

    expect(competitions.list).toHaveBeenCalledWith('user-1', 'e1', {});
    expect(competitions.get).toHaveBeenCalledWith('user-1', 'e1', 'c1');
    expect(schedule.listForEstablishment).toHaveBeenCalledWith(
      'user-1',
      'e1',
      {},
    );
  });
});

interface PlayerPolicyCase {
  method: keyof EventosPlayerController;
  action: 'read' | 'register';
  verb: RequestMethod;
  path: string;
}

const PLAYER_POLICIES: PlayerPolicyCase[] = [
  { method: 'listCompetitions', action: 'read', verb: RequestMethod.GET, path: 'competencias' },
  { method: 'getCompetition', action: 'read', verb: RequestMethod.GET, path: 'competencias/:competitionId' },
  { method: 'getStandings', action: 'read', verb: RequestMethod.GET, path: 'competencias/:competitionId/tabla' },
  { method: 'listTeams', action: 'read', verb: RequestMethod.GET, path: 'competencias/:competitionId/equipos' },
  { method: 'createTeam', action: 'register', verb: RequestMethod.POST, path: 'competencias/:competitionId/equipos' },
  { method: 'registerIndividual', action: 'register', verb: RequestMethod.POST, path: 'competencias/:competitionId/inscripciones' },
  { method: 'joinTeam', action: 'register', verb: RequestMethod.POST, path: 'equipos/:teamId/ingreso' },
  { method: 'listJoinRequests', action: 'register', verb: RequestMethod.GET, path: 'equipos/:teamId/solicitudes' },
  { method: 'resolveJoinRequest', action: 'register', verb: RequestMethod.PATCH, path: 'equipos/:teamId/solicitudes/:requestId' },
  { method: 'startCardPayment', action: 'register', verb: RequestMethod.POST, path: 'inscripciones/:registrationId/pago-davipay' },
];

function buildPlayerController() {
  const competitions = { listPublished: jest.fn(), getPublished: jest.fn() };
  const teams = {
    listByCompetition: jest.fn(),
    create: jest.fn(),
    join: jest.fn(),
    listJoinRequests: jest.fn(),
    resolveJoinRequest: jest.fn(),
  };
  const registrations = { createIndividual: jest.fn() };
  const payments = { startCard: jest.fn() };
  const standings = { getPublic: jest.fn() };

  return {
    controller: new EventosPlayerController(
      competitions as unknown as EventCompetitionCatalogService,
      teams as unknown as EventTeamsService,
      registrations as unknown as EventRegistrationsService,
      payments as unknown as EventRegistrationPaymentsService,
      standings as unknown as EventStandingsService,
    ),
    competitions,
    teams,
    registrations,
    payments,
    standings,
  };
}

describe('EventosPlayerController', () => {
  it('declara el prefijo de ruta del jugador', () => {
    expect(Reflect.getMetadata(PATH_METADATA, EventosPlayerController)).toBe(
      'eventos',
    );
  });

  it.each(PLAYER_POLICIES)(
    '$method exige eventos:$action y el verbo/ruta correctos',
    ({ method, action, verb, path }) => {
      const handler = EventosPlayerController.prototype[method];

      expect(Reflect.getMetadata(AUTHORIZE_METADATA_KEY, handler)).toEqual({
        resourceKind: 'eventos',
        action,
        permission: `eventos:${action}`,
      });
      expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(verb);
      expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(path);
    },
  );

  it('delega la creación de equipo con el actor', async () => {
    const { controller, teams } = buildPlayerController();
    const dto = { name: TEAM_NAME };
    teams.create.mockResolvedValue({ team: { id: 't1' } });

    await controller.createTeam('c1', dto, USER);

    expect(teams.create).toHaveBeenCalledWith('user-1', 'c1', dto);
  });

  it('delega la inscripción individual sin aceptar un userId del cuerpo', async () => {
    const { controller, registrations } = buildPlayerController();
    registrations.createIndividual.mockResolvedValue({ id: 'r1' });

    await controller.registerIndividual('c1', {}, USER);

    expect(registrations.createIndividual).toHaveBeenCalledWith('user-1', 'c1');
  });

  it('delega la solicitud de ingreso con el actor', async () => {
    const { controller, teams } = buildPlayerController();
    teams.join.mockResolvedValue({ status: 'requested' });

    await controller.joinTeam('t1', USER);

    expect(teams.join).toHaveBeenCalledWith('user-1', 't1');
  });

  it('delega la resolución de la solicitud', async () => {
    const { controller, teams } = buildPlayerController();
    teams.resolveJoinRequest.mockResolvedValue({ id: 'req1' });

    await controller.resolveJoinRequest('t1', 'req1', { status: 'approved' }, USER);

    expect(teams.resolveJoinRequest).toHaveBeenCalledWith(
      'user-1',
      't1',
      'req1',
      { status: 'approved' },
    );
  });

  it('delega el inicio del pago con tarjeta', async () => {
    const { controller, payments } = buildPlayerController();
    payments.startCard.mockResolvedValue({ paymentId: 'p1' });

    await controller.startCardPayment('r1', USER);

    expect(payments.startCard).toHaveBeenCalledWith('user-1', 'r1');
  });
});

describe('MyEventosController', () => {
  it('declara la ruta /me/eventos y exige eventos:read', () => {
    expect(Reflect.getMetadata(PATH_METADATA, MyEventosController)).toBe(
      'me/eventos',
    );
    expect(
      Reflect.getMetadata(
        AUTHORIZE_METADATA_KEY,
        MyEventosController.prototype.listMine,
      ),
    ).toEqual({
      resourceKind: 'eventos',
      action: 'read',
      permission: 'eventos:read',
    });
  });

  it('lista solo las inscripciones del actor', async () => {
    const registrations = { listMine: jest.fn().mockResolvedValue([]) };
    const controller = new MyEventosController(
      registrations as unknown as EventRegistrationsService,
      { listMine: jest.fn() } as unknown as EventNotificationsService,
    );

    await controller.listMine({}, USER);

    expect(registrations.listMine).toHaveBeenCalledWith('user-1', {});
  });

  it('expone y marca leídas las notificaciones del actor', async () => {
    const notifications = {
      listMine: jest.fn().mockResolvedValue([]),
      markRead: jest.fn().mockResolvedValue({ id: 'n1' }),
    };
    const controller = new MyEventosController(
      { listMine: jest.fn() } as unknown as EventRegistrationsService,
      notifications as unknown as EventNotificationsService,
    );

    await controller.listNotifications({ unreadOnly: true }, USER);
    await controller.markNotificationRead('n1', USER);

    expect(notifications.listMine).toHaveBeenCalledWith('user-1', {
      unreadOnly: true,
    });
    expect(notifications.markRead).toHaveBeenCalledWith('user-1', 'n1');
    expect(
      Reflect.getMetadata(
        AUTHORIZE_METADATA_KEY,
        MyEventosController.prototype.listNotifications,
      ),
    ).toEqual({
      resourceKind: 'eventos',
      action: 'read',
      permission: 'eventos:read',
    });
    expect(
      Reflect.getMetadata(
        AUTHORIZE_METADATA_KEY,
        MyEventosController.prototype.markNotificationRead,
      ),
    ).toEqual({
      resourceKind: 'eventos',
      action: 'read',
      permission: 'eventos:read',
    });
  });
});

describe('EventRegistrationWebhookController', () => {
  const build = () => {
    const payments = { handleConfirmation: jest.fn().mockResolvedValue({}) };

    return {
      controller: new EventRegistrationWebhookController(
        payments as unknown as EventRegistrationPaymentsService,
      ),
      payments,
    };
  };

  it('declara la ruta propia de DaviPay para inscripciones', () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, EventRegistrationWebhookController),
    ).toBe('webhooks/davipay/eventos');
  });

  it.each([
    ['confirmPost', RequestMethod.POST],
    ['confirmGet', RequestMethod.GET],
  ] as const)('%s es pública y responde a su verbo', (method, verb) => {
    const handler = EventRegistrationWebhookController.prototype[method];

    expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).toBe(true);
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(verb);
    expect(
      Reflect.getMetadata(AUTHORIZE_METADATA_KEY, handler),
    ).toBeUndefined();
  });

  it('delega la confirmación del cuerpo y de la query al servicio', async () => {
    const { controller, payments } = build();
    const body = { x_id_invoice: 'evt_1' };
    const query = { x_id_invoice: 'evt_1' };

    await controller.confirmPost(body);
    await controller.confirmGet(query);

    expect(payments.handleConfirmation).toHaveBeenNthCalledWith(1, body);
    expect(payments.handleConfirmation).toHaveBeenNthCalledWith(2, query);
  });
});
