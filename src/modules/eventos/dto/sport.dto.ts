import { ApiProperty } from '@nestjs/swagger';

export class SportDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'futbol' })
  code!: string;

  @ApiProperty({ example: 'Fútbol' })
  name!: string;
}
