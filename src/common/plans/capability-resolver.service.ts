import { Injectable } from '@nestjs/common';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/prisma/prisma.service';
import type { CapabilityCode } from './capabilities';

const CAPABILITIES_CACHE_TTL_MS = 60_000;
const AUTHORIZATION_VERSION_ID = 1;

export interface ResolvedPlan {
  /** Slug estable del plan (`free`, `basic`, `premium`, …). */
  id: string;
  /** Nombre visible; nunca se compara en código. */
  name: string;
}

export interface ResolvedCapabilities {
  establishmentId: string;
  plan: ResolvedPlan;
  /** Claves ordenadas alfabéticamente, sin duplicados. */
  capabilities: CapabilityCode[];
}

interface CacheEntry {
  expiresAt: number;
  value: ResolvedCapabilities;
}

/**
 * Resuelve las capacidades del plan de un establecimiento.
 *
 * Misma forma y misma caché que `PermissionResolver`: mapa en memoria por
 * instancia, TTL 60 s y la versión global de autorización en la clave. La
 * versión la incrementan los triggers de `plans`, `plan_benefits` y
 * `establishments.plan_id`, así que cambiar un beneficio o mover una sede de
 * plan invalida la caché en la siguiente petición.
 *
 * La caché es solo del lado del API: una capacidad retirada deja de verse en
 * la siguiente lectura, pero las filas ya creadas (reservas, competencias) no
 * se borran.
 */
@Injectable()
export class CapabilityResolver {
  private readonly cache = new Map<string, CacheEntry>();

  constructor(private readonly prisma: PrismaService) {}

  async resolve(establishmentId: string): Promise<ResolvedCapabilities> {
    const version = await this.readAuthorizationVersion();
    const cacheKey = `plans:v1:establishment:${establishmentId}:v${version}`;

    const cached = this.cache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cloneResolved(cached.value);
    }

    const resolved = await this.load(establishmentId);
    this.cache.set(cacheKey, {
      expiresAt: Date.now() + CAPABILITIES_CACHE_TTL_MS,
      value: cloneResolved(resolved),
    });

    return resolved;
  }

  /** `true` cuando el plan del establecimiento incluye la capacidad. */
  async has(
    establishmentId: string,
    capability: CapabilityCode,
  ): Promise<boolean> {
    const resolved = await this.resolve(establishmentId);
    return resolved.capabilities.includes(capability);
  }

  /**
   * Limpia toda la caché. Pensado para tests o para un reinicio controlado;
   * en operación normal la invalidación ocurre al cambiar la versión global.
   */
  invalidate(): void {
    this.cache.clear();
  }

  private async readAuthorizationVersion(): Promise<string> {
    const row = await this.prisma.authorizationVersion.findUnique({
      where: { id: AUTHORIZATION_VERSION_ID },
      select: { version: true },
    });

    return (row?.version ?? 1n).toString();
  }

  private async load(establishmentId: string): Promise<ResolvedCapabilities> {
    const establishment = await this.prisma.establishment.findUnique({
      where: { id: establishmentId },
      select: {
        id: true,
        plan: {
          select: {
            id: true,
            name: true,
            benefits: {
              select: { capabilityCode: true },
              orderBy: { capabilityCode: 'asc' },
            },
          },
        },
      },
    });

    if (!establishment) {
      throw new AppError(
        404,
        'ESTABLISHMENT_NOT_FOUND',
        'El establecimiento no existe.',
      );
    }

    return {
      establishmentId: establishment.id,
      plan: {
        id: establishment.plan.id,
        name: establishment.plan.name,
      },
      capabilities: establishment.plan.benefits.map(
        (benefit) => benefit.capabilityCode as CapabilityCode,
      ),
    };
  }
}

function cloneResolved(value: ResolvedCapabilities): ResolvedCapabilities {
  return {
    ...value,
    plan: { ...value.plan },
    capabilities: [...value.capabilities],
  };
}
