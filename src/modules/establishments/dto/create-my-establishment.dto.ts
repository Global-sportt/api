import { OmitType } from '@nestjs/swagger';
import { CreateEstablishmentDto } from './create-establishment.dto';

/** Alta de sede por el usuario autenticado (onboarding sin permiso de plataforma). */
export class CreateMyEstablishmentDto extends OmitType(CreateEstablishmentDto, [
  'ownerUserId',
] as const) {}