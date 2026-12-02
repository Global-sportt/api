import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  PaymentMethod,
  RegistrationStatus,
} from '@prisma/client';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsUUID,
  Max,
  Min,
} from 'class-validator';

/**
 * La inscripción individual no necesita cuerpo: la competencia, el jugador y
 * el costo se resuelven en el servidor. Se conserva un DTO para que Swagger
 * documente el contrato y para poder añadir campos opcionales sin romper la
 * ruta.
 */
export class CreateIndividualRegistrationDto {
  @ApiPropertyOptional({
    description: 'Reservado. El jugador y el monto se resuelven en el servidor.',
    deprecated: true,
  })
  @IsOptional()
  @IsUUID()
  readonly userId?: string;
}

export class UpdateRegistrationStatusDto {
  @ApiProperty({
    enum: RegistrationStatus,
    description:
      '`confirmed` exige pago si la competencia tiene costo; `rejected` y `cancelled` cierran la inscripción.',
  })
  @IsEnum(RegistrationStatus)
  status!: RegistrationStatus;
}

export class RegisterRegistrationPaymentDto {
  @ApiProperty({
    enum: PaymentMethod,
    description:
      'Pago manual de la sede. `card` no se registra aquí: usa el endpoint de DaviPay.',
  })
  @IsEnum(PaymentMethod)
  method!: PaymentMethod;
}

export class RegistrationDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  competitionId!: string;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  teamId!: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  userId!: string | null;

  @ApiProperty({ enum: RegistrationStatus })
  status!: RegistrationStatus;

  @ApiPropertyOptional({ enum: PaymentMethod, nullable: true })
  paymentMethod!: PaymentMethod | null;

  @ApiProperty({ example: '50000', description: 'Unidades mínimas, como string.' })
  amountMinor!: string;

  @ApiProperty({ example: 'COP' })
  currency!: string;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  paidAt!: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  groupId!: string | null;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ format: 'date-time' })
  updatedAt!: string;
}

export class RegistrationWithCompetitorDto extends RegistrationDto {
  @ApiPropertyOptional({ nullable: true, example: 'Los Cóndores' })
  teamName!: string | null;

  @ApiPropertyOptional({ nullable: true, example: 'Ana Jugadora' })
  playerName!: string | null;
}

export class MyRegistrationDto extends RegistrationDto {
  @ApiProperty({ example: 'Copa de Fútbol 2027' })
  competitionName!: string;

  @ApiProperty({ example: 'futbol' })
  sportCode!: string;

  @ApiPropertyOptional({ nullable: true, example: 'Los Cóndores' })
  teamName!: string | null;
}

export class ListRegistrationsQueryDto {
  @ApiPropertyOptional({ enum: RegistrationStatus })
  @IsOptional()
  @IsEnum(RegistrationStatus)
  status?: RegistrationStatus;

  @ApiPropertyOptional({ example: 50, minimum: 1, maximum: 100, default: 50 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class RegistrationPaymentResponseDto {
  @ApiProperty({ format: 'uuid' })
  registrationId!: string;

  @ApiProperty({ enum: RegistrationStatus })
  status!: RegistrationStatus;

  @ApiProperty({ enum: PaymentMethod })
  paymentMethod!: PaymentMethod;

  @ApiProperty({ format: 'date-time' })
  paidAt!: string;

  @ApiProperty({ example: '50000' })
  amountMinor!: string;
}

export class RegistrationCardPaymentResponseDto {
  @ApiProperty({ format: 'uuid' })
  paymentId!: string;

  @ApiProperty({ example: 'evt_9f3c…' })
  reference!: string;

  @ApiProperty({ example: 'pending' })
  status!: string;

  @ApiProperty({ example: '50000' })
  amountMinor!: string;

  @ApiProperty({ example: 'COP' })
  currency!: string;

  @ApiProperty({
    description:
      'Sesión de checkout del proveedor. El formulario de tarjeta lo renderiza DaviPay, nunca esta API.',
  })
  checkout!: {
    sessionId: string;
    checkoutScriptUrl: string;
    testMode: boolean;
  };
}
