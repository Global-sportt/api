import { createChecks, type DbCheck } from '../../../scripts/verify-db-constraints';
import { AUTHZ_SCHEMA, BOOKING_TRIGGER_NAME, PARTIAL_INDEX_NAME, SYSTEM_KEY_TRIGGER_NAME } from './mocks/script-fixtures';


// Pruebas del verificador con un doble de base de datos: se comprueba que
// cada inspección queda acotada al esquema de la suite y que un trigger o una
// función homónimos de otro esquema no satisfacen la verificación.

interface Call {
  sql: string;
  params: unknown[];
}

type RowsFor = (sql: string, params: unknown[]) => unknown[];

function fakeDb(rowsFor: RowsFor): {
  calls: Call[];
  query: <T extends Record<string, unknown>>(
    sql: string,
    ...params: unknown[]
  ) => Promise<T[]>;
} {
  const calls: Call[] = [];
  return {
    calls,
    query: async <T extends Record<string, unknown>>(
      sql: string,
      ...params: unknown[]
    ): Promise<T[]> => {
      calls.push({ sql, params });
      return rowsFor(sql, params) as T[];
    },
  };
}

function findCheck(checks: DbCheck[], name: string): DbCheck {
  const check = checks.find((item) => item.name === name);
  if (!check) throw new Error(`verificación no encontrada: ${name}`);
  return check;
}

const SCHEMA = AUTHZ_SCHEMA;

const responsibleTrigger = (schemaName: string) => ({
  trigger_name: 'bookings_set_responsible_admin',
  table_name: 'bookings',
  schema_name: schemaName,
  function_name: 'set_booking_responsible_admin',
  definition:
    'CREATE TRIGGER bookings_set_responsible_admin BEFORE INSERT ON bookings ' +
    'FOR EACH ROW EXECUTE FUNCTION set_booking_responsible_admin()',
});

describe('createChecks: trigger de responsable en bookings', () => {
  const name = BOOKING_TRIGGER_NAME;

  it('consulta pg_trigger acotada al esquema de la suite', async () => {
    const { calls, query } = fakeDb((sql, params) =>
      sql.includes('pg_trigger') && sql.includes('bookings_set_responsible_admin')
        ? [responsibleTrigger(String(params[0]))]
        : [],
    );
    const check = findCheck(createChecks({ query, schema: SCHEMA }), name);

    await expect(check.run()).resolves.toBeUndefined();

    const triggerQuery = calls.find((call) =>
      call.sql.includes('pg_trigger'),
    );
    expect(triggerQuery).toBeDefined();
    expect(triggerQuery?.sql).toContain('n.nspname = $1');
    expect(triggerQuery?.sql).toContain("c.relname = 'bookings'");
    expect(triggerQuery?.params[0]).toBe(SCHEMA);
  });

  it('rechaza un trigger homónimo de otro esquema', async () => {
    const { query } = fakeDb((sql) =>
      sql.includes('pg_trigger') && sql.includes('bookings_set_responsible_admin')
        ? [responsibleTrigger('public')]
        : [],
    );
    const check = findCheck(createChecks({ query, schema: SCHEMA }), name);

    await expect(check.run()).rejects.toThrow(
      /pertenece al esquema public, no a cu_authz/,
    );
  });

  it('falla cuando el trigger no existe en la suite', async () => {
    const { query } = fakeDb(() => []);
    const check = findCheck(createChecks({ query, schema: SCHEMA }), name);

    await expect(check.run()).rejects.toThrow(
      /Falta bookings_set_responsible_admin/,
    );
  });
});

describe('createChecks: trigger Q8', () => {
  const name = SYSTEM_KEY_TRIGGER_NAME;
  const definition = [
    'CREATE FUNCTION enforce_group_grant_scope() RETURNS trigger AS $$',
    'BEGIN',
    "  IF NEW.system_key = 'global:platform-admin' THEN",
    '    RETURN NEW;',
    '  END IF;',
    'END',
    '$$ LANGUAGE plpgsql',
  ].join('\n');

  it('busca la función solo en el esquema de la suite', async () => {
    const { calls, query } = fakeDb((sql, params) =>
      sql.includes('pg_proc') && sql.includes('enforce_group_grant_scope')
        ? [{ definition, schema_name: String(params[0]) }]
        : [],
    );
    const check = findCheck(createChecks({ query, schema: SCHEMA }), name);

    await expect(check.run()).resolves.toBeUndefined();

    const functionQuery = calls.find((call) => call.sql.includes('pg_proc'));
    expect(functionQuery?.sql).toContain('n.nspname = $1');
    expect(functionQuery?.params[0]).toBe(SCHEMA);
  });

  it('rechaza la función si vive en otro esquema', async () => {
    const { query } = fakeDb(() => [{ definition, schema_name: 'public' }]);
    const check = findCheck(createChecks({ query, schema: SCHEMA }), name);

    await expect(check.run()).rejects.toThrow(
      /enforce_group_grant_scope vive en public, no en cu_authz/,
    );
  });

  it('sigue exigiendo system_key y el slug mutable fuera del trigger', async () => {
    const { query } = fakeDb(() => [
      { definition: 'SELECT group_slug FROM security_groups', schema_name: SCHEMA },
    ]);
    const check = findCheck(createChecks({ query, schema: SCHEMA }), name);

    await expect(check.run()).rejects.toThrow(/no usa system_key/);
  });
});

describe('createChecks: índices parciales', () => {
  const name = PARTIAL_INDEX_NAME;

  const indexdefs = [
    [
      'security_groups_global_slug_key',
      'CREATE UNIQUE INDEX security_groups_global_slug_key ON security_groups USING btree (slug) WHERE (establishment_id IS NULL)',
    ],
    [
      'security_groups_establishment_id_slug_key',
      'CREATE UNIQUE INDEX security_groups_establishment_id_slug_key ON security_groups USING btree (establishment_id, slug) WHERE (establishment_id IS NOT NULL)',
    ],
    [
      'security_groups_global_system_key_key',
      'CREATE UNIQUE INDEX security_groups_global_system_key_key ON security_groups USING btree (system_key) WHERE ((establishment_id IS NULL) AND (system_key IS NOT NULL))',
    ],
    [
      'security_groups_establishment_id_system_key_key',
      'CREATE UNIQUE INDEX security_groups_establishment_id_system_key_key ON security_groups USING btree (establishment_id, system_key) WHERE ((establishment_id IS NOT NULL) AND (system_key IS NOT NULL))',
    ],
  ] as const;

  it('consulta pg_indexes acotada al esquema de la suite', async () => {
    const { calls, query } = fakeDb((sql) =>
      sql.includes('pg_indexes')
        ? indexdefs.map(([indexname, indexdef]) => ({ indexname, indexdef }))
        : [],
    );
    const check = findCheck(createChecks({ query, schema: SCHEMA }), name);

    await expect(check.run()).resolves.toBeUndefined();

    const indexQuery = calls.find((call) => call.sql.includes('pg_indexes'));
    expect(indexQuery?.sql).toContain('schemaname = $1');
    expect(indexQuery?.params[0]).toBe(SCHEMA);
  });

  it('falla si falta un índice parcial', async () => {
    const { query } = fakeDb((sql) =>
      sql.includes('pg_indexes')
        ? indexdefs
            .slice(0, 3)
            .map(([indexname, indexdef]) => ({ indexname, indexdef }))
        : [],
    );
    const check = findCheck(createChecks({ query, schema: SCHEMA }), name);

    await expect(check.run()).rejects.toThrow(
      /Falta el índice parcial security_groups_establishment_id_system_key_key/,
    );
  });
});

describe('createChecks: constraints de bookings', () => {
  it('resuelve la relación con el esquema de la suite, no con search_path', async () => {
    const definition =
      'FOREIGN KEY (space_id, establishment_id) REFERENCES spaces(id, establishment_id) ON DELETE CASCADE';
    const { calls, query } = fakeDb((sql, params) =>
      sql.includes('pg_constraint') &&
      params[0] === '"cu_authz"."bookings"' &&
      params[1] === 'bookings_space_id_establishment_id_fkey'
        ? [{ definition }]
        : [],
    );
    const check = findCheck(
      createChecks({ query, schema: SCHEMA }),
      'FK compuesta bookings(space_id, establishment_id)',
    );

    await expect(check.run()).resolves.toBeUndefined();

    const constraintQuery = calls.find((call) =>
      call.sql.includes('pg_constraint'),
    );
    expect(constraintQuery?.params[0]).toBe('"cu_authz"."bookings"');
  });

  it('falla si la FK no existe en el esquema de la suite', async () => {
    const { query } = fakeDb(() => []);
    const check = findCheck(
      createChecks({ query, schema: SCHEMA }),
      'FK compuesta bookings(space_id, establishment_id)',
    );

    await expect(check.run()).rejects.toThrow(/Falta la FK compuesta de bookings/);
  });
});
