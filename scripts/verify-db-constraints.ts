/**
 * Verificador determinista de las constraints SQL que Prisma no puede
 * representar en `schema.prisma` (F-04) y de las invariantes Q8/F-10.
 *
 * Uso:
 *   npm run db:verify-constraints --workspace=@reservas/api
 *   DATABASE_URL=...postgresql://.../reservas_test npx ts-node scripts/verify-db-constraints.ts
 *
 * Falla con exit code 1 si falta cualquier FK, constraint de exclusión,
 * índice parcial, trigger o marcador de sistema. Se ejecuta en cada
 * `npm run test:e2e` después de migrar y sembrar `reservas_test`.
 *
 * Todas las consultas están acotadas al esquema de la conexión
 * (`?schema=cu_<suite>`): un trigger o una función con el mismo nombre en
 * otro esquema de la misma base no satisface ninguna verificación.
 */
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';

type Row = Record<string, unknown>;

export interface QueryFn {
  <T extends Row = Row>(sql: string, ...params: unknown[]): Promise<T[]>;
}

export interface ChecksContext {
  /** Ejecuta SQL contra la base bajo verificación. */
  query: QueryFn;
  /** Esquema de la suite; toda inspección se limita a él. */
  schema: string;
}

export interface DbCheck {
  name: string;
  run: () => Promise<void>;
}

interface TriggerRow extends Row {
  trigger_name: string;
  table_name: string;
  schema_name: string;
  function_name: string;
  definition: string;
}

export function assert(
  condition: unknown,
  message: string,
): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

export function quoteIdentifier(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function includesAll(value: string, fragments: readonly string[]): boolean {
  return fragments.every((fragment) => value.includes(fragment));
}

/**
 * Construye las verificaciones para un esquema concreto. Exportado para poder
 * probarlas con un doble de base de datos, sin Postgres real.
 */
export function createChecks({ query, schema }: ChecksContext): DbCheck[] {
  const checks: DbCheck[] = [];

  const check = (name: string, run: () => Promise<void>): void => {
    checks.push({ name, run });
  };

  /** Nombre calificado (`"schema"."tabla"`): `::regclass` con `search_path`. */
  const relation = (table: string): string =>
    `${quoteIdentifier(schema)}.${quoteIdentifier(table)}`;

  async function constraintDefinition(
    table: string,
    name: string,
  ): Promise<string | null> {
    const rows = await query<{ definition: string }>(
      `SELECT pg_get_constraintdef(oid) AS definition
         FROM pg_constraint
        WHERE conrelid = $1::regclass
          AND conname = $2`,
      relation(table),
      name,
    );
    return rows[0]?.definition ?? null;
  }

  async function indexDefinitions(): Promise<Map<string, string>> {
    const rows = await query<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef
         FROM pg_indexes
        WHERE schemaname = $1 AND tablename = 'security_groups'`,
      schema,
    );
    return new Map(rows.map((row) => [row.indexname, row.indexdef]));
  }

  function assertTriggerSchema(trigger: TriggerRow, name: string): void {
    assert(
      trigger.schema_name === schema,
      `${name} pertenece al esquema ${trigger.schema_name}, no a ${schema}`,
    );
  }

  check('migración authz_system_key_guards aplicada', async () => {
    const rows = await query<{ count: bigint }>(
      `SELECT count(*) AS count
         FROM ${relation('_prisma_migrations')}
        WHERE migration_name = '20261127030000_authz_system_key_guards'
          AND finished_at IS NOT NULL
          AND rolled_back_at IS NULL`,
    );
    assert(
      rows[0]?.count === 1n,
      'La migración 20261127030000_authz_system_key_guards no está aplicada',
    );
  });

  check('columna security_groups.system_key', async () => {
    const rows = await query<{ data_type: string; is_nullable: string }>(
      `SELECT data_type, is_nullable
         FROM information_schema.columns
        WHERE table_schema = $1
          AND table_name = 'security_groups'
          AND column_name = 'system_key'`,
      schema,
    );
    assert(rows.length === 1, 'Falta security_groups.system_key');
    assert(rows[0].data_type === 'text', 'system_key debe ser TEXT');
    assert(rows[0].is_nullable === 'YES', 'system_key debe ser nullable');
  });

  check('FK compuesta bookings(space_id, establishment_id)', async () => {
    const definition = await constraintDefinition(
      'bookings',
      'bookings_space_id_establishment_id_fkey',
    );
    assert(definition, 'Falta la FK compuesta de bookings');
    assert(
      includesAll(definition, [
        'FOREIGN KEY (space_id, establishment_id)',
        'REFERENCES spaces(id, establishment_id)',
        'ON DELETE CASCADE',
      ]),
      `FK compuesta inesperada: ${definition}`,
    );
  });

  check('FK simple bookings(space_id) usada por Prisma', async () => {
    const definition = await constraintDefinition(
      'bookings',
      'bookings_space_id_fkey',
    );
    assert(definition, 'Falta bookings_space_id_fkey');
    assert(
      includesAll(definition, [
        'FOREIGN KEY (space_id) REFERENCES spaces(id)',
        'ON DELETE CASCADE',
      ]),
      `FK simple inesperada: ${definition}`,
    );
  });

  check('exclusión bookings_no_overlap (GiST)', async () => {
    const rows = await query<{ contype: string; definition: string }>(
      `SELECT contype::text AS contype, pg_get_constraintdef(oid) AS definition
         FROM pg_constraint
        WHERE conrelid = $1::regclass
          AND conname = 'bookings_no_overlap'`,
      relation('bookings'),
    );
    assert(rows.length === 1, 'Falta bookings_no_overlap');
    assert(rows[0].contype === 'x', 'bookings_no_overlap no es EXCLUDE');
    assert(
      includesAll(rows[0].definition, [
        'EXCLUDE USING gist',
        'space_id WITH =',
        "tstzrange(starts_at, ends_at, '[)'::text) WITH &&",
        "'pending_payment'",
        "'confirmed'",
        "'checked_in'",
      ]),
      `Definición de exclusión inesperada: ${rows[0].definition}`,
    );
  });

  check('exclusiones de turnos (sede y responsable)', async () => {
    const expected: Record<
      string,
      { fragments: readonly string[]; forbidden?: readonly string[] }
    > = {
      // La exclusión de la sede cubre todos los estados: un intervalo ya
      // cerrado no se puede volver a cubrir o el cierre diario contaría dos
      // veces las mismas reservas.
      shifts_no_establishment_overlap: {
        fragments: [
          'EXCLUDE USING gist',
          'establishment_id WITH =',
          "tstzrange(starts_at, ends_at, '[)'::text) WITH &&",
        ],
        forbidden: ["status = 'open'"],
      },
      shifts_no_responsible_overlap: {
        fragments: [
          'EXCLUDE USING gist',
          'responsible_user_id WITH =',
          "tstzrange(starts_at, ends_at, '[)'::text) WITH &&",
          "status = 'open'",
        ],
      },
    };

    for (const [name, rule] of Object.entries(expected)) {
      const definition = await constraintDefinition('shifts', name);
      assert(definition, `Falta ${name}`);
      assert(
        includesAll(definition, rule.fragments),
        `Definición inesperada de ${name}: ${definition}`,
      );
      for (const fragment of rule.forbidden ?? []) {
        assert(
          !definition.includes(fragment),
          `${name} no debe restringirse a un estado: ${definition}`,
        );
      }
    }
  });

  check('checks y FK de aislamiento de la foto de turno', async () => {
    const statusCheck = await constraintDefinition(
      'shifts',
      'shifts_status_close_check',
    );
    assert(statusCheck, 'Falta shifts_status_close_check');
    assert(
      includesAll(statusCheck, ['status', 'closed_at', 'closed_by_user_id']),
      `Definición inesperada de shifts_status_close_check: ${statusCheck}`,
    );

    const countsCheck = await constraintDefinition(
      'shift_closes',
      'shift_closes_counts_check',
    );
    assert(countsCheck, 'Falta shift_closes_counts_check');
    assert(
      includesAll(countsCheck, [
        'bookings_count >= 0',
        'no_show_count <= bookings_count',
        'cancelled_count >= 0',
      ]),
      `Definición inesperada de shift_closes_counts_check: ${countsCheck}`,
    );

    const isolationFk = await constraintDefinition(
      'shift_closes',
      'shift_closes_shift_id_establishment_id_fkey',
    );
    assert(isolationFk, 'Falta la FK compuesta shift_closes → shifts');
    assert(
      includesAll(isolationFk, [
        'FOREIGN KEY (shift_id, establishment_id)',
        'REFERENCES shifts(id, establishment_id)',
        'ON DELETE CASCADE',
      ]),
      `FK de aislamiento inesperada: ${isolationFk}`,
    );

    const migrations = await query<{ count: bigint }>(
      `SELECT count(*) AS count
         FROM ${relation('_prisma_migrations')}
        WHERE migration_name = '20261213130100_shift_snapshot_responsible'
          AND finished_at IS NOT NULL
          AND rolled_back_at IS NULL`,
    );
    assert(
      migrations[0]?.count === 1n,
      'La migración 20261213121000_shift_snapshot_responsible no está aplicada',
    );
  });

  check('trigger de responsable en bookings', async () => {
    const rows = await query<TriggerRow>(
      `SELECT t.tgname AS trigger_name,
              c.relname AS table_name,
              n.nspname AS schema_name,
              p.proname AS function_name,
              pg_get_triggerdef(t.oid) AS definition
         FROM pg_trigger t
         JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_proc p ON p.oid = t.tgfoid
        WHERE n.nspname = $1
          AND c.relname = 'bookings'
          AND t.tgname = 'bookings_set_responsible_admin'
          AND NOT t.tgisinternal`,
      schema,
    );
    assert(rows.length === 1, 'Falta bookings_set_responsible_admin');
    assertTriggerSchema(rows[0], 'bookings_set_responsible_admin');
    assert(
      rows[0].function_name === 'set_booking_responsible_admin',
      'El trigger no ejecuta set_booking_responsible_admin',
    );
    assert(
      includesAll(rows[0].definition, ['BEFORE INSERT ON', 'FOR EACH ROW']),
      `Evento inesperado del trigger: ${rows[0].definition}`,
    );
  });

  check('triggers de caja en bookings', async () => {
    const rows = await query<TriggerRow>(
      `SELECT t.tgname AS trigger_name, p.proname AS function_name
         FROM pg_trigger t
         JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_proc p ON p.oid = t.tgfoid AND p.pronamespace = n.oid
        WHERE n.nspname = $1 AND c.relname = 'bookings'
          AND t.tgenabled IN ('O', 'A') AND NOT t.tgisinternal`,
      schema,
    );
    for (const [name, fn] of [
      ['bookings_lock_cash_day', 'lock_cash_booking_day'],
      ['bookings_invalidate_cash_count', 'invalidate_booking_cash_count'],
    ]) {
      assert(rows.some((row) => row.trigger_name === name && row.function_name === fn), 'Falta ' + name);
    }
  });

  check('checks de bookings (rango, total, hold)', async () => {
    const expected: Record<string, readonly string[]> = {
      bookings_time_range_check: ['CHECK', 'ends_at > starts_at'],
      bookings_total_minor_check: ['CHECK', 'total_minor >= 0'],
      bookings_pending_expiry_check: [
        'CHECK',
        "status <> 'pending_payment'",
        'expires_at IS NOT NULL',
      ],
    };

    for (const [name, fragments] of Object.entries(expected)) {
      const definition = await constraintDefinition('bookings', name);
      assert(definition, `Falta ${name}`);
      assert(
        includesAll(definition, fragments),
        `Definición inesperada de ${name}: ${definition}`,
      );
    }
  });

  check('índices parciales de security_groups', async () => {
    const indexes = await indexDefinitions();

    const expected: Record<string, readonly string[]> = {
      security_groups_global_slug_key: [
        'CREATE UNIQUE INDEX',
        'USING btree (slug)',
        'WHERE (establishment_id IS NULL)',
      ],
      security_groups_establishment_id_slug_key: [
        'CREATE UNIQUE INDEX',
        'USING btree (establishment_id, slug)',
        'WHERE (establishment_id IS NOT NULL)',
      ],
      security_groups_global_system_key_key: [
        'CREATE UNIQUE INDEX',
        'USING btree (system_key)',
        'WHERE ((establishment_id IS NULL) AND (system_key IS NOT NULL))',
      ],
      security_groups_establishment_id_system_key_key: [
        'CREATE UNIQUE INDEX',
        'USING btree (establishment_id, system_key)',
        'WHERE ((establishment_id IS NOT NULL) AND (system_key IS NOT NULL))',
      ],
    };

    for (const [name, fragments] of Object.entries(expected)) {
      const definition = indexes.get(name);
      assert(definition, `Falta el índice parcial ${name}`);
      assert(
        includesAll(definition, fragments),
        `Índice ${name} inesperado: ${definition}`,
      );
    }

    const tenantSlug = indexes.get(
      'security_groups_establishment_id_slug_key',
    );
    assert(
      tenantSlug && tenantSlug.includes('WHERE'),
      'El índice tenant (establishment_id, slug) dejó de ser parcial',
    );
  });

  check('trigger Q8 usa system_key y no slug', async () => {
    const rows = await query<{ definition: string; schema_name: string }>(
      `SELECT pg_get_functiondef(p.oid) AS definition,
              n.nspname AS schema_name
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = $1
          AND p.proname = 'enforce_group_grant_scope'
          AND p.pronargs = 0`,
      schema,
    );
    assert(rows.length === 1, 'Falta enforce_group_grant_scope()');
    assert(
      rows[0].schema_name === schema,
      `enforce_group_grant_scope vive en ${rows[0].schema_name}, no en ${schema}`,
    );
    const definition = rows[0].definition;
    assert(
      definition.includes('system_key'),
      'enforce_group_grant_scope no usa system_key',
    );
    assert(
      !definition.includes('group_slug'),
      'enforce_group_grant_scope todavía depende del slug mutable',
    );
    assert(
      definition.includes("'global:platform-admin'"),
      'enforce_group_grant_scope no reserva platform para global:platform-admin',
    );
  });

  check('triggers esperados y sus eventos', async () => {
    const rows = await query<TriggerRow>(
      `SELECT t.tgname AS trigger_name,
              c.relname AS table_name,
              n.nspname AS schema_name,
              p.proname AS function_name,
              pg_get_triggerdef(t.oid) AS definition
         FROM pg_trigger t
         JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_proc p ON p.oid = t.tgfoid
        WHERE n.nspname = $1 AND NOT t.tgisinternal`,
      schema,
    );
    const triggers = new Map(rows.map((row) => [row.trigger_name, row]));

    const versionTriggers: Record<string, string> = {
      trg_permissions_authz_version: 'permissions',
      trg_security_groups_authz_version: 'security_groups',
      trg_security_group_permissions_authz_version:
        'security_group_permissions',
      trg_memberships_authz_version: 'memberships',
      trg_user_global_groups_authz_version: 'user_global_groups',
      trg_membership_groups_authz_version: 'membership_groups',
    };

    for (const [name, table] of Object.entries(versionTriggers)) {
      const trigger = triggers.get(name);
      assert(trigger, `Falta el trigger ${name}`);
      assertTriggerSchema(trigger, name);
      assert(
        trigger.table_name === table,
        `${name} está en ${trigger.table_name}, se esperaba ${table}`,
      );
      assert(
        trigger.function_name === 'bump_authz_version',
        `${name} no ejecuta bump_authz_version`,
      );
      assert(
        trigger.definition.includes('AFTER INSERT OR DELETE OR UPDATE'),
        `${name} no es AFTER INSERT/UPDATE/DELETE`,
      );
    }

    const required: Record<
      string,
      { table: string; fn: string; fragments: readonly string[] }
    > = {
      trg_security_group_permissions_grant_scope: {
        table: 'security_group_permissions',
        fn: 'enforce_group_grant_scope',
        fragments: ['BEFORE INSERT OR UPDATE ON', 'FOR EACH ROW'],
      },
      trg_permissions_allowed_scopes: {
        table: 'permissions',
        fn: 'enforce_permission_allowed_scopes',
        fragments: ['BEFORE UPDATE OF allowed_scopes ON', 'FOR EACH ROW'],
      },
      trg_security_groups_grant_integrity: {
        table: 'security_groups',
        fn: 'enforce_security_group_grant_integrity',
        fragments: ['BEFORE UPDATE ON', 'FOR EACH ROW'],
      },
    };

    for (const [name, expected] of Object.entries(required)) {
      const trigger = triggers.get(name);
      assert(trigger, `Falta el trigger ${name}`);
      assertTriggerSchema(trigger, name);
      assert(
        trigger.table_name === expected.table,
        `${name} está en ${trigger.table_name}, se esperaba ${expected.table}`,
      );
      assert(
        trigger.function_name === expected.fn,
        `${name} no ejecuta ${expected.fn}`,
      );
      assert(
        includesAll(trigger.definition, expected.fragments),
        `${name} tiene un evento inesperado: ${trigger.definition}`,
      );
    }
  });

  check('check de system_key y extensión btree_gist', async () => {
    const rows = await query<{ definition: string }>(
      `SELECT pg_get_constraintdef(oid) AS definition
         FROM pg_constraint
        WHERE conrelid = $1::regclass
          AND conname = 'security_groups_system_key_check'`,
      relation('security_groups'),
    );
    assert(rows.length === 1, 'Falta security_groups_system_key_check');
    assert(
      includesAll(rows[0].definition, [
        'system_key IS NULL',
        'is_system',
        "'global:platform-admin'",
        "'establishment:owner'",
      ]),
      `Check de system_key inesperado: ${rows[0].definition}`,
    );

    const extension = await query<{ count: bigint }>(
      `SELECT count(*) AS count FROM pg_extension WHERE extname = 'btree_gist'`,
    );
    assert(extension[0]?.count === 1n, 'Falta la extensión btree_gist');
  });

  check('marcadores de sistema sembrados y coherentes', async () => {
    const groups = await query<{
      slug: string;
      scope: string;
      system_key: string | null;
      is_system: boolean;
    }>(
      `SELECT slug, scope::text AS scope, system_key, is_system
         FROM ${relation('security_groups')}`,
    );

    const expectedBySlug: Record<string, string> = {
      'global:player': 'player',
      'global:platform-admin': 'platform-admin',
      'establishment:owner': 'owner',
      'establishment:staff': 'staff',
    };

    const knownSlugs = new Set(Object.values(expectedBySlug));
    const known = groups.filter((group) => knownSlugs.has(group.slug));

    for (const group of groups) {
      if (group.system_key === null) continue;
      assert(group.is_system, `Grupo ${group.slug} tiene system_key sin is_system`);
      assert(
        group.system_key.startsWith(`${group.scope}:`),
        `system_key ${group.system_key} no coincide con scope ${group.scope}`,
      );
    }

    for (const group of known) {
      const expectedKey = Object.entries(expectedBySlug).find(
        ([, slug]) => slug === group.slug,
      )?.[0];
      assert(
        expectedKey,
        `No hay system_key esperado para el slug ${group.slug}`,
      );
      assert(
        group.system_key === expectedKey,
        `El grupo ${group.slug} (${group.scope}) tiene system_key ${group.system_key ?? 'NULL'}, se esperaba ${expectedKey}`,
      );
    }

    for (const key of ['global:player', 'global:platform-admin']) {
      const matches = groups.filter((group) => group.system_key === key);
      assert(
        matches.length === 1,
        `Se esperaba exactamente un grupo ${key}, hay ${matches.length}`,
      );
    }

    const establishments = await query<{ count: bigint }>(
      `SELECT count(*) AS count FROM ${relation('establishments')}`,
    );
    const establishmentCount = establishments[0]?.count ?? 0n;

    if (establishmentCount > 0n) {
      const tenants = await query<{ establishment_id: string }>(
        `SELECT e.id AS establishment_id
           FROM ${relation('establishments')} e
          WHERE NOT EXISTS (
            SELECT 1 FROM ${relation('security_groups')} sg
             WHERE sg.establishment_id = e.id
               AND sg.system_key = 'establishment:owner'
          )
             OR NOT EXISTS (
            SELECT 1 FROM ${relation('security_groups')} sg
             WHERE sg.establishment_id = e.id
               AND sg.system_key = 'establishment:staff'
          )`,
      );
      assert(
        tenants.length === 0,
        `Hay ${tenants.length} sede(s) sin grupos system_key owner/staff provisionados`,
      );
    }
  });

  return checks;
}

async function currentSchema(prisma: PrismaClient): Promise<string> {
  const rows = await prisma.$queryRawUnsafe<{ schema: string }[]>(
    'SELECT current_schema() AS schema',
  );
  const schema = rows[0]?.schema;
  if (!schema) {
    throw new Error('No se pudo resolver el esquema actual de la conexión.');
  }
  return schema;
}

async function main(): Promise<void> {
  const prisma = new PrismaClient();
  let failures = 0;

  try {
    const schema = await currentSchema(prisma);
    console.log(`[verify-db-constraints] esquema de la suite: ${schema}`);

    const checks = createChecks({
      query: <T extends Row = Row>(sql: string, ...params: unknown[]) =>
        prisma.$queryRawUnsafe<T[]>(sql, ...params),
      schema,
    });

    for (const item of checks) {
      try {
        await item.run();
        console.log(`[OK] ${item.name}`);
      } catch (error) {
        failures += 1;
        const message = error instanceof Error ? error.message : String(error);
        console.error(`[FAIL] ${item.name}: ${message}`);
      }
    }

    if (failures > 0) {
      throw new Error(`${failures} verificación(es) de constraints fallaron.`);
    }

    console.log(`\n${checks.length} verificaciones SQL OK.`);
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
