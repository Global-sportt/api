import { plainToInstance } from 'class-transformer';
import { validate, type ValidationError } from 'class-validator';
import { CreatePlanDto } from '@/modules/plans/dto/create-plan.dto';

function errorPaths(
  errors: ValidationError[],
  prefix = '',
): string[] {
  return errors.flatMap((error) => {
    const path = prefix ? `${prefix}.${error.property}` : error.property;
    const own = Object.keys(error.constraints ?? {}).length > 0 ? [path] : [];

    return [...own, ...errorPaths(error.children ?? [], path)];
  });
}

async function errorsFor(payload: Record<string, unknown>): Promise<string[]> {
  const dto = plainToInstance(CreatePlanDto, payload);

  return errorPaths(await validate(dto as object));
}

describe('CreatePlanDto', () => {
  it('acepta un plan con al menos un beneficio', async () => {
    const dto = plainToInstance(CreatePlanDto, {
      name: 'Plan competencias',
      benefits: [
        { capability: 'eventos.gestionar', label: 'Competencias' },
        { capability: 'noticias.crear', label: 'Noticias' },
      ],
    });

    await expect(validate(dto as object)).resolves.toEqual([]);
    expect(dto.benefits[0]).toBeInstanceOf(Object);
  });

  it('exige el nombre y al menos un beneficio', async () => {
    await expect(errorsFor({ benefits: [] })).resolves.toEqual(
      expect.arrayContaining(['name', 'benefits']),
    );
  });

  it('rechaza un nombre demasiado corto o demasiado largo', async () => {
    await expect(
      errorsFor({
        name: 'ab',
        benefits: [{ capability: 'eventos.gestionar', label: 'Competencias' }],
      }),
    ).resolves.toContain('name');

    await expect(
      errorsFor({
        name: 'x'.repeat(81),
        benefits: [{ capability: 'eventos.gestionar', label: 'Competencias' }],
      }),
    ).resolves.toContain('name');
  });

  it('rechaza una capacidad fuera del catálogo', async () => {
    await expect(
      errorsFor({
        name: 'Plan raro',
        benefits: [{ capability: 'eventos.borrar', label: 'Borrar' }],
      }),
    ).resolves.toContain('benefits.0.capability');
  });

  it('rechaza un texto de beneficio vacío o demasiado largo', async () => {
    await expect(
      errorsFor({
        name: 'Plan corto',
        benefits: [{ capability: 'eventos.gestionar', label: 'ab' }],
      }),
    ).resolves.toContain('benefits.0.label');

    await expect(
      errorsFor({
        name: 'Plan largo',
        benefits: [
          { capability: 'eventos.gestionar', label: 'x'.repeat(161) },
        ],
      }),
    ).resolves.toContain('benefits.0.label');
  });

  it('rechaza beneficios que no son objetos', async () => {
    await expect(
      errorsFor({ name: 'Plan raro', benefits: ['eventos.gestionar'] }),
    ).resolves.toContain('benefits.0');
  });
});
