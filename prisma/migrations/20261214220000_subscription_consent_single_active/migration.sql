-- Un solo consentimiento vigente por (suscripción, tipo), también bajo
-- concurrencia.
--
-- El servicio leía el consentimiento vigente y creaba otro cuando no lo había:
-- dos peticiones simultáneas leían «ninguno» e insertaban dos filas vigentes del
-- mismo tipo. La unicidad no se puede expresar en `schema.prisma` (Prisma 6 no
-- modela índices parciales), así que vive aquí, como los índices parciales de
-- `security_groups` (ADR-016).
--
-- La violación única (23505) es el candado: el perdedor de la carrera relee la
-- fila ganadora y responde el mismo estado sin escribir un segundo evento.
--
-- El índice cubre además la lectura del consentimiento vigente
-- (`(subscription_id, type) WHERE revoked_at IS NULL`), así que el índice no
-- único `(subscription_id, type, revoked_at)` se conserva porque el cliente
-- Prisma lo conoce y `migrate diff` lo exige.

-- 1. Conserva el histórico antes de crear el índice: si ya hubiera dos filas
--    vigentes del mismo tipo, se queda vigente la de `granted_at` más reciente
--    (desempate por `id`) y las demás pasan a revocadas en la fecha de esa
--    concesión, que es cuando dejaron de estar vigentes. No se borra ninguna
--    fila: el histórico de consentimientos es parte de la auditoría y
--    `revoked_at` es la única forma de dejar de estar vigente.
--
--    `revoked_by_user_id` queda NULL en las filas que cierra esta migración:
--    la deduplicación es un proceso automático y nadie revocó ese
--    consentimiento. Atribuirlo a quien concedió el consentimiento que
--    prevalece —o a cualquier otra persona— inventaría una acción de un
--    usuario real sobre otro, así que el campo (nullable) solo se rellena
--    cuando la revocación la hace una persona a través del servicio.
--
--    Sin este paso el `CREATE UNIQUE INDEX` abortaría en cualquier base con
--    duplicados previos y la migración no se podría desplegar.
WITH ranked AS (
  SELECT
    "id",
    FIRST_VALUE("granted_at") OVER ranked_group AS "superseded_at",
    ROW_NUMBER() OVER ranked_group AS "position"
  FROM "subscription_consents"
  WHERE "revoked_at" IS NULL
  WINDOW ranked_group AS (
    PARTITION BY "subscription_id", "type"
    ORDER BY "granted_at" DESC, "id" DESC
  )
)
UPDATE "subscription_consents" AS consent
   SET "revoked_at" = ranked."superseded_at",
       "revoked_by_user_id" = NULL
  FROM ranked
 WHERE consent."id" = ranked."id"
   AND ranked."position" > 1;

-- 2. La invariante: dos consentimientos vigentes del mismo tipo no caben.
CREATE UNIQUE INDEX "subscription_consents_single_active_key"
    ON "subscription_consents" ("subscription_id", "type")
    WHERE "revoked_at" IS NULL;
