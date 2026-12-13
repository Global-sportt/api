import {
  Controller,
  Get,
  HttpStatus,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { AuthenticatedOnly } from '@/common/authz/authenticated-only.decorator';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import type { AuthenticatedPrincipal } from '@/common/types/express';
import {
  PermissionsQueryDto,
  PermissionsSnapshotDto,
} from './dto/permissions-snapshot.dto';
import { SessionPermissionsService } from './services/session-permissions.service';

@ApiTags('auth', 'Portal web', 'App móvil')
@Controller('auth')
export class SessionPermissionsController {
  constructor(private readonly permissions: SessionPermissionsService) {}

  @AuthenticatedOnly()
  @Get('me/permissions')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Permisos efectivos de la sesión',
    description:
      'Proyecta el mapa código → alcance que la API entrega a Cerbos. Es una puerta de presentación: la autorización sigue en cada endpoint. Sin establishmentId devuelve el contexto global; con él, la membresía activa de esa sede. Una sede ajena o inexistente responde como «sin membresía», sin revelar si existe.',
  })
  @ApiOkResponse({ type: PermissionsSnapshotDto })
  @ApiResponse({ status: 304, description: 'El snapshot no cambió' })
  async snapshot(
    @CurrentUser() principal: AuthenticatedPrincipal,
    @Query() query: PermissionsQueryDto,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const snapshot = await this.permissions.getSnapshot(
      principal.userId,
      query.establishmentId,
    );
    const etag = `"${snapshot.version}"`;

    res.setHeader('Cache-Control', 'private, no-cache');
    res.setHeader('Vary', 'Authorization, Cookie');
    res.setHeader('ETag', etag);
    res.setHeader('X-Permissions-Version', snapshot.version);

    if (ifNoneMatch(req.headers['if-none-match'], etag)) {
      res.status(HttpStatus.NOT_MODIFIED).end();
      return;
    }

    res.status(HttpStatus.OK).json(snapshot);
  }
}

/**
 * Compara `If-None-Match` con el ETag actual. Acepta ETags débiles (`W/"..."`)
 * porque el proxy o la compresión pueden debilitarlos, y el comodín `*`.
 * Las comas dentro de un ETag entre comillas no separan candidatos.
 */
function ifNoneMatch(
  header: string | string[] | undefined,
  etag: string,
): boolean {
  const value = Array.isArray(header) ? header.join(',') : header;
  if (!value) return false;

  return splitEtags(value).some(
    (candidate) =>
      candidate === '*' || candidate === etag || candidate === `W/${etag}`,
  );
}

function splitEtags(value: string): string[] {
  const candidates: string[] = [];
  let current = '';
  let quoted = false;

  for (const char of value) {
    if (char === '"') {
      quoted = !quoted;
      current += char;
      continue;
    }
    if (char === ',' && !quoted) {
      candidates.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }

  candidates.push(current.trim());
  return candidates.filter(Boolean);
}
