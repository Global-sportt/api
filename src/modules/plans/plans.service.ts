import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  AUTHZ_PERMISSION_RESOLVER,
  type PermissionResolver,
} from '@/common/authz/authorization.types';
import {
  CAPABILITY_CATALOG,
  isCapabilityCode,
} from '@/common/plans/capabilities';
import { CapabilityResolver } from '@/common/plans/capability-resolver.service';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/prisma/prisma.service';
import type { CreatePlanDto } from './dto/create-plan.dto';
import type {
  EstablishmentCapabilitiesResponse,
  PlanCapabilityResponse,
  PlanResponse,
} from './plans.types';

const PLAN_SELECT = {
  id: true,
  name: true,
  benefits: {
    select: { capabilityCode: true, label: true },
    orderBy: { capabilityCode: 'asc' },
  },
} satisfies Prisma.PlanSelect;

type PlanRow = Prisma.PlanGetPayload<{ select: typeof PLAN_SELECT }>;

@Injectable()
export class PlansService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly capabilities: CapabilityResolver,
    @Inject(AUTHZ_PERMISSION_RESOLVER)
    private readonly permissions: PermissionResolver,
  ) {}

  async list(): Promise<PlanResponse[]> {
    const plans = await this.prisma.plan.findMany({
      select: PLAN_SELECT,
      orderBy: { id: 'asc' },
    });

    return plans.map(toPlanResponse);
  }

  /** Catálogo de capacidades que un beneficio puede encender. */
  listCapabilities(): PlanCapabilityResponse[] {
    return CAPABILITY_CATALOG.map((capability) => ({
      code: capability.code,
      name: capability.name,
      description: capability.description,
    }));
  }

  /**
   * Detalle de un plan: identificador, nombre y beneficios. Un id desconocido
   * responde 404; el listado no se usa como sustituto.
   */
  async getById(planId: string): Promise<PlanResponse> {
    const id = typeof planId === 'string' ? planId.trim() : '';
    if (!id) {
      throw new AppError(404, 'PLAN_NOT_FOUND', 'El plan no existe.');
    }

    const plan = await this.prisma.plan.findUnique({
      where: { id },
      select: PLAN_SELECT,
    });
    if (!plan) {
      throw new AppError(404, 'PLAN_NOT_FOUND', 'El plan no existe.');
    }

    return toPlanResponse(plan);
  }

  /**
   * Crea un plan con sus beneficios.
   *
   * El endpoint no inventa precio ni duración: solo recibe el nombre visible y
   * la lista de beneficios. El identificador estable se deriva del nombre; dos
   * planes con el mismo nombre (o el mismo identificador) responden 409.
   */
  async create(dto: CreatePlanDto): Promise<PlanResponse> {
    const name = typeof dto.name === 'string' ? dto.name.trim() : '';
    if (name.length < 3 || name.length > 80) {
      throw validationError('name', 'El nombre debe tener entre 3 y 80 caracteres.');
    }

    const normalized = normalizeBenefits(dto.benefits);

    const id = slugify(name);
    if (!id) {
      throw validationError(
        'name',
        'El nombre no permite generar un identificador válido.',
      );
    }

    const clash = await this.prisma.plan.findFirst({
      where: { OR: [{ id }, { name }] },
      select: { id: true },
    });
    if (clash) {
      throw new AppError(
        409,
        'PLAN_ALREADY_EXISTS',
        'Ya existe un plan con ese nombre o identificador.',
      );
    }

    try {
      const created = await this.prisma.plan.create({
        data: {
          id,
          name,
          benefits: { create: normalized },
        },
        select: PLAN_SELECT,
      });

      return toPlanResponse(created);
    } catch (error: unknown) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new AppError(
          409,
          'PLAN_ALREADY_EXISTS',
          'Ya existe un plan con ese nombre o identificador.',
        );
      }

      throw error;
    }
  }

  /**
   * Contexto de autorización de la sede: claves del grupo y capacidades del
   * plan activo, cada una en su lista. `TenantGuard` ya validó que la sede
   * existe y que el solicitante tiene membresía activa (o es el Maestro).
   */
  async contextFor(
    establishmentId: string,
    userId: string,
  ): Promise<EstablishmentCapabilitiesResponse> {
    const [plan, principal] = await Promise.all([
      this.capabilities.resolve(establishmentId),
      this.permissions.resolve(userId, establishmentId),
    ]);

    return {
      establishmentId: plan.establishmentId,
      plan: plan.plan,
      permissions: { ...principal.permissions },
      capabilities: [...plan.capabilities],
    };
  }
}

function toPlanResponse(plan: PlanRow): PlanResponse {
  return {
    id: plan.id,
    name: plan.name,
    benefits: plan.benefits.map((benefit) => ({
      capability: benefit.capabilityCode,
      label: benefit.label,
    })),
  };
}

interface NormalizedBenefit {
  capabilityCode: string;
  label: string;
}

/**
 * Valida y normaliza los beneficios de un plan nuevo.
 *
 * Vive fuera de la clase para no engordar `create`: el tope de líneas por
 * método es parte del presupuesto de arquitectura y esta validación no cambia
 * con el estado del servicio.
 */
function normalizeBenefits(
  benefits: CreatePlanDto['benefits'],
): NormalizedBenefit[] {
  const list = Array.isArray(benefits) ? benefits : [];
  if (list.length === 0) {
    throw validationError(
      'benefits',
      'El plan debe incluir al menos un beneficio.',
    );
  }

  const seen = new Set<string>();

  return list.map((benefit, index) => {
    const label = typeof benefit.label === 'string' ? benefit.label.trim() : '';
    const capability =
      typeof benefit.capability === 'string' ? benefit.capability.trim() : '';

    if (label.length < 3 || label.length > 160) {
      throw validationError(
        `benefits.${index}.label`,
        'El texto del beneficio debe tener entre 3 y 160 caracteres.',
      );
    }

    if (!isCapabilityCode(capability)) {
      throw validationError(
        `benefits.${index}.capability`,
        `La capacidad "${capability}" no existe en el catálogo.`,
      );
    }

    if (seen.has(capability)) {
      throw validationError(
        `benefits.${index}.capability`,
        'No se admiten dos beneficios con la misma capacidad.',
      );
    }
    seen.add(capability);

    return { capabilityCode: capability, label };
  });
}

function validationError(field: string, message: string): AppError {
  return new AppError(400, 'VALIDATION_ERROR', message, [
    { field, constraints: [message] },
  ]);
}

/**
 * Identificador estable a partir del nombre visible: minúsculas, sin acentos y
 * con guiones. `Básico` pasa a `basico`; nunca se compara contra el nombre.
 */
export function slugify(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
}
