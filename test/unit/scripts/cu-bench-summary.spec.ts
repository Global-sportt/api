import {
  analyzeSql,
  assertConnectedTarget,
  benchPublicCode,
  benchPublicCodeSql,
  cityListingSql,
  diffCityCounts,
  quoteIdentifier,
  resolveBenchTarget,
  truncateSql,
} from '../../../scripts/cu-bench-summary';
import { CITY } from './mocks/script-fixtures';


// Pruebas del guard del benchmark sin base de datos: solo la resolución del
// destino y el SQL calificado que se ejecutaría antes de truncar.

const url = (database: string, schema: string): string =>
  `postgresql://reservas:secreto@127.0.0.1:54347/${database}?schema=${schema}`;

describe('resolveBenchTarget', () => {
  it('acepta la base de test y un esquema de suite cu_*', () => {
    const target = resolveBenchTarget({
      TEST_DATABASE_URL: url('reservas_test', 'cu_bench'),
    });

    expect(target).toEqual({
      databaseUrl: url('reservas_test', 'cu_bench'),
      databaseName: 'reservas_test',
      schema: 'cu_bench',
    });
  });

  it('prefiere TEST_DATABASE_URL sobre DATABASE_URL', () => {
    const target = resolveBenchTarget({
      TEST_DATABASE_URL: url('reservas_test', 'cu_bench'),
      DATABASE_URL: url('reservas', 'public'),
    });

    expect(target.schema).toBe('cu_bench');
  });

  it('rechaza una base distinta de reservas_test aunque ALLOW_NON_TEST_DATABASE=1', () => {
    expect(() =>
      resolveBenchTarget({
        TEST_DATABASE_URL: url('reservas_prod', 'cu_bench'),
        ALLOW_NON_TEST_DATABASE: '1',
      }),
    ).toThrow(/exige la base "reservas_test"/);
  });

  it('rechaza el esquema public aunque la base sea reservas_test', () => {
    expect(() =>
      resolveBenchTarget({ TEST_DATABASE_URL: url('reservas_test', 'public') }),
    ).toThrow(/no es de una suite cu_\*/);
  });

  it('rechaza esquemas cu_ con caracteres fuera del patrón', () => {
    expect(() =>
      resolveBenchTarget({
        TEST_DATABASE_URL: url('reservas_test', 'cu_bench"; DROP SCHEMA public'),
      }),
    ).toThrow(/no es de una suite cu_\*/);
  });

  it('rechaza una URL ausente o no PostgreSQL', () => {
    expect(() => resolveBenchTarget({})).toThrow(/no está definida/);
    expect(() =>
      resolveBenchTarget({ TEST_DATABASE_URL: 'mysql://host/reservas_test' }),
    ).toThrow(/no es una URL válida de PostgreSQL/);
  });
});

describe('SQL calificado por esquema', () => {
  it('trunca solo las tablas del esquema indicado', () => {
    expect(truncateSql('cu_bench')).toBe(
      'TRUNCATE TABLE "cu_bench".establishments, "cu_bench".users CASCADE',
    );
  });

  it('analiza solo las tablas del esquema indicado', () => {
    expect(analyzeSql('cu_bench')).toBe(
      'ANALYZE "cu_bench".establishments, "cu_bench".users, "cu_bench".spaces, "cu_bench".bookings',
    );
  });

  it('escapa comillas en el identificador del esquema', () => {
    expect(quoteIdentifier('cu_x"y')).toBe('"cu_x""y"');
    expect(truncateSql('cu_x"y')).toContain('"cu_x""y".establishments');
  });
});

describe('assertConnectedTarget', () => {
  const target = {
    databaseUrl: url('reservas_test', 'cu_bench'),
    databaseName: 'reservas_test',
    schema: 'cu_bench',
  };

  it('pasa cuando la conexión apunta al destino declarado', async () => {
    const queries: string[] = [];
    await expect(
      assertConnectedTarget(async (sql) => {
        queries.push(sql);
        return [{ database: 'reservas_test', schema: 'cu_bench' }];
      }, target),
    ).resolves.toBeUndefined();
    expect(queries[0]).toContain('current_database()');
    expect(queries[0]).toContain('current_schema()');
  });

  it('falla si el esquema real no es el declarado', async () => {
    await expect(
      assertConnectedTarget(
        async () => [{ database: 'reservas_test', schema: 'public' }],
        target,
      ),
    ).rejects.toThrow(/no se trunca nada/);
  });

  it('falla si la base real no es la declarada', async () => {
    await expect(
      assertConnectedTarget(
        async () => [{ database: 'reservas', schema: 'cu_bench' }],
        target,
      ),
    ).rejects.toThrow(/"reservas_test"\."cu_bench"/);
  });

  it('falla si no hay fila de destino', async () => {
    await expect(assertConnectedTarget(async () => [], target)).rejects.toThrow(
      /no se trunca nada/,
    );
  });
});

describe('código público sintético', () => {
  it('es único para 2 sedes × 11 canchas en todas las franjas', () => {
    const codes = new Set<string>();
    for (let establishment = 1; establishment <= 2; establishment += 1) {
      for (let space = 1; space <= 11; space += 1) {
        for (let day = 0; day < 3; day += 1) {
          for (let slot = 0; slot < 2; slot += 1) {
            codes.add(benchPublicCode(establishment, space, day, slot));
          }
        }
      }
    }
    expect(codes.size).toBe(2 * 11 * 3 * 2);
  });

  it('separa cada dimensión y no recorta el código', () => {
    expect(benchPublicCode(2, 11, 3, 1)).toBe('CUB-2-11-3-1');
    // La suma con lpad de la versión anterior daba el mismo valor para estos
    // dos tuples y violaba bookings_public_code_key.
    expect(benchPublicCode(1, 11, 0, 0)).not.toBe(benchPublicCode(2, 1, 0, 0));
    for (const code of [
      benchPublicCode(1, 11, 0, 0),
      benchPublicCode(2, 1, 0, 0),
      benchPublicCode(40, 3, 419, 3),
    ]) {
      expect(code).toMatch(/^CUB-\d+-\d+-\d+-\d+$/);
    }
  });

  it('la expresión SQL usa los cuatro segmentos y no trunca con lpad', () => {
    const sql = benchPublicCodeSql();
    expect(sql).toBe("'CUB-' || est || '-' || s || '-' || d || '-' || h");
    expect(sql).not.toMatch(/lpad|substr|left\(/i);
  });
});

describe('listado por ciudad', () => {
  it('suma relaciones por sede antes de unir (sin fan-out)', () => {
    const sql = cityListingSql();
    // Una subconsulta por relación, cada una agrupada por sede.
    expect(sql.match(/GROUP BY establishment_id/g)).toHaveLength(2);
    expect(sql).toMatch(/FROM spaces[\s\S]*GROUP BY establishment_id/);
    expect(sql).toMatch(/FROM bookings[\s\S]*GROUP BY establishment_id/);
    // Nada de unir bookings directo a establishments ni de tapar el fan-out
    // con count(DISTINCT ...).
    expect(sql).not.toMatch(/LEFT JOIN bookings\s+b\b/i);
    expect(sql).not.toMatch(/count\(\s*DISTINCT/i);
    expect(sql).toContain("coalesce(e.city, '(sin ciudad)')");
  });

  it('acepta la paridad con tres canchas y una reserva', () => {
    expect(
      diffCityCounts(
        [{ city: CITY, establishments: 1, spaces: 3, bookings: 1 }],
        [{ city: CITY, establishments: 1, spaces: 3, bookings: 1 }],
      ),
    ).toEqual([]);
  });

  it('detecta el conteo multiplicado por el fan-out', () => {
    const mismatches = diffCityCounts(
      [{ city: CITY, establishments: 1, spaces: 3, bookings: 1 }],
      [{ city: CITY, establishments: 1, spaces: 3, bookings: 3 }],
    );
    expect(mismatches).toEqual([
      { city: CITY, field: 'bookings', prisma: 1, sql: 3 },
    ]);
  });

  it('detecta una ciudad presente solo en un lado', () => {
    const mismatches = diffCityCounts(
      [{ city: CITY, establishments: 1, spaces: 3, bookings: 1 }],
      [],
    );
    expect(mismatches).toEqual([
      { city: CITY, field: 'establishments', prisma: 1, sql: 0 },
      { city: CITY, field: 'spaces', prisma: 3, sql: 0 },
      { city: CITY, field: 'bookings', prisma: 1, sql: 0 },
    ]);
  });
});
