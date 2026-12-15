import { ApiProperty } from '@nestjs/swagger';
import { ValidateBy } from 'class-validator';
import cities from './residence-cities.json';

// DANE, DIVIPOLA (corte 30/12/2024). Se conservan los ceros iniciales.
// https://www.datos.gov.co/Mapas-Nacionales/DIVIPOLA-C-digos-municipios/gdxc-w37w
export class ResidenceCityDto {
  @ApiProperty({ example: '05001' })
  code!: string;

  @ApiProperty({ example: 'Medellín' })
  name!: string;

  @ApiProperty({ example: 'Antioquia' })
  department!: string;
}

export const residenceCities: readonly ResidenceCityDto[] = cities;
const byCode = new Map(residenceCities.map(city => [city.code, city.name]));

export function IsResidenceCity() {
  return ValidateBy({
    name: 'isResidenceCity',
    validator: {
      validate(value: unknown, args) {
        const input = args?.object as { residenceCity?: unknown } | undefined;
        return (
          typeof value === 'string' &&
          typeof input?.residenceCity === 'string' &&
          byCode.get(value) === input.residenceCity
        );
      },
      defaultMessage: () => 'Selecciona una ciudad de Colombia que corresponda al código DIVIPOLA.',
    },
  });
}
