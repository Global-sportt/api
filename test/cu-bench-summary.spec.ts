import {
  analyzeSql,
  assertConnectedTarget,
  quoteIdentifier,
  resolveBenchTarget,
  truncateSql,
} from '../scripts/cu-bench-summary';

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
