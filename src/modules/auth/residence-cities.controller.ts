import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '@/common/decorators/public.decorator';
import { ResidenceCityDto, residenceCities } from './residence-catalog';

@ApiTags('auth', 'Portal web')
@Controller('auth')
export class ResidenceCitiesController {
  @Public()
  @Get('residence-cities')
  @ApiOperation({ summary: 'Consultar el catálogo DIVIPOLA de Colombia para el registro' })
  @ApiOkResponse({ type: ResidenceCityDto, isArray: true })
  residenceCities(): readonly ResidenceCityDto[] {
    return residenceCities;
  }
}
