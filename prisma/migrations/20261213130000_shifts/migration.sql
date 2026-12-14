-- Turnos operativos por sede y día, con foto inmutable al cerrar.
--
-- `date` es la fecha local (calendario) de la sede, igual que en `day_closes`:
-- ni la unicidad ni los filtros dependen de la zona horaria del servidor.
-- El intervalo viaja como `timestamptz` y es semiabierto [starts_at, ends_at).

CREATE TYPE "ShiftStatus" AS ENUM ('open', 'closed');

CREATE TABLE "shifts" (
    "id" UUID NOT NULL,
    "establishment_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "starts_at" TIMESTAMPTZ(6) NOT NULL,
    "ends_at" TIMESTAMPTZ(6) NOT NULL,
    "status" "ShiftStatus" NOT NULL DEFAULT 'open',
    "responsible_user_id" UUID NOT NULL,
    "opened_at" TIMESTAMPTZ(6) NOT NULL,
    "opened_by_user_id" UUID NOT NULL,
    "closed_at" TIMESTAMPTZ(6),
    "closed_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "shifts_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "shift_closes" (
    "id" UUID NOT NULL,
    "shift_id" UUID NOT NULL,
    "establishment_id" UUID NOT NULL,
    "closed_at" TIMESTAMPTZ(6) NOT NULL,
    "closed_by_user_id" UUID NOT NULL,
    "reopened_at" TIMESTAMPTZ(6),
    "reopened_by_user_id" UUID,
    "bookings_count" INTEGER NOT NULL,
    "no_show_count" INTEGER NOT NULL,
    "cancelled_count" INTEGER NOT NULL,
    "total_minor" BIGINT NOT NULL,
    "adjustments_total_minor" BIGINT NOT NULL,
    "currency" TEXT NOT NULL,

    CONSTRAINT "shift_closes_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "shift_close_payment_totals" (
    "id" UUID NOT NULL,
    "shift_close_id" UUID NOT NULL,
    "payment_method" "PaymentMethod" NOT NULL,
    "bookings_count" INTEGER NOT NULL,
    "total_minor" BIGINT NOT NULL,

    CONSTRAINT "shift_close_payment_totals_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "shift_close_adjustments" (
    "id" UUID NOT NULL,
    "shift_close_id" UUID NOT NULL,
    "payment_method" "PaymentMethod" NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "reason" TEXT NOT NULL,

    CONSTRAINT "shift_close_adjustments_pkey" PRIMARY KEY ("id")
);

-- Clave compuesta de aislamiento: la foto referencia el turno y su sede a la
-- vez, así que una fila nunca cruza de establecimiento.
CREATE UNIQUE INDEX "shifts_id_establishment_id_key"
  ON "shifts"("id", "establishment_id");

CREATE INDEX "shifts_establishment_id_date_idx"
  ON "shifts"("establishment_id", "date");

CREATE INDEX "shifts_establishment_id_status_idx"
  ON "shifts"("establishment_id", "status");

CREATE INDEX "shifts_responsible_user_id_starts_at_idx"
  ON "shifts"("responsible_user_id", "starts_at");

CREATE INDEX "shift_closes_shift_id_closed_at_idx"
  ON "shift_closes"("shift_id", "closed_at");

CREATE INDEX "shift_closes_establishment_id_closed_at_idx"
  ON "shift_closes"("establishment_id", "closed_at");

CREATE UNIQUE INDEX "shift_close_payment_totals_shift_close_id_payment_method_key"
  ON "shift_close_payment_totals"("shift_close_id", "payment_method");

CREATE INDEX "shift_close_adjustments_shift_close_id_idx"
  ON "shift_close_adjustments"("shift_close_id");

ALTER TABLE "shifts"
  ADD CONSTRAINT "shifts_establishment_id_fkey"
  FOREIGN KEY ("establishment_id") REFERENCES "establishments"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- El responsable, quien abre y quien cierra son evidencia de auditoría: no se
-- borran en cascada con el usuario.
ALTER TABLE "shifts"
  ADD CONSTRAINT "shifts_responsible_user_id_fkey"
  FOREIGN KEY ("responsible_user_id") REFERENCES "users"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "shifts"
  ADD CONSTRAINT "shifts_opened_by_user_id_fkey"
  FOREIGN KEY ("opened_by_user_id") REFERENCES "users"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "shifts"
  ADD CONSTRAINT "shifts_closed_by_user_id_fkey"
  FOREIGN KEY ("closed_by_user_id") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "shift_closes"
  ADD CONSTRAINT "shift_closes_shift_id_establishment_id_fkey"
  FOREIGN KEY ("shift_id", "establishment_id")
  REFERENCES "shifts"("id", "establishment_id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "shift_closes"
  ADD CONSTRAINT "shift_closes_closed_by_user_id_fkey"
  FOREIGN KEY ("closed_by_user_id") REFERENCES "users"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "shift_closes"
  ADD CONSTRAINT "shift_closes_reopened_by_user_id_fkey"
  FOREIGN KEY ("reopened_by_user_id") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "shift_close_payment_totals"
  ADD CONSTRAINT "shift_close_payment_totals_shift_close_id_fkey"
  FOREIGN KEY ("shift_close_id") REFERENCES "shift_closes"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "shift_close_adjustments"
  ADD CONSTRAINT "shift_close_adjustments_shift_close_id_fkey"
  FOREIGN KEY ("shift_close_id") REFERENCES "shift_closes"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- Un turno nace abierto y se cierra con actor y fecha; el estado y sus marcas
-- no pueden contradecirse.
ALTER TABLE "shifts"
  ADD CONSTRAINT "shifts_time_range_check"
  CHECK ("ends_at" > "starts_at");

ALTER TABLE "shifts"
  ADD CONSTRAINT "shifts_status_close_check"
  CHECK (
    ("status" <> 'closed' OR ("closed_at" IS NOT NULL AND "closed_by_user_id" IS NOT NULL)) AND
    ("status" <> 'open' OR ("closed_at" IS NULL AND "closed_by_user_id" IS NULL))
  );

-- La foto de turno es un agregado no negativo. `no_show_count` es un
-- subconjunto de `bookings_count`; `cancelled_count` se informa aparte y no
-- suma a `total_minor` (misma regla que el cierre diario).
ALTER TABLE "shift_closes"
  ADD CONSTRAINT "shift_closes_counts_check"
  CHECK (
    "bookings_count" >= 0 AND
    "no_show_count" >= 0 AND
    "no_show_count" <= "bookings_count" AND
    "cancelled_count" >= 0
  );

ALTER TABLE "shift_closes"
  ADD CONSTRAINT "shift_closes_total_minor_check"
  CHECK ("total_minor" >= 0);

ALTER TABLE "shift_close_payment_totals"
  ADD CONSTRAINT "shift_close_payment_totals_counts_check"
  CHECK ("bookings_count" >= 0 AND "total_minor" >= 0);

-- Un ajuste de cero no es un ajuste; el motivo es obligatorio y acotado.
ALTER TABLE "shift_close_adjustments"
  ADD CONSTRAINT "shift_close_adjustments_amount_check"
  CHECK ("amount_minor" <> 0);

ALTER TABLE "shift_close_adjustments"
  ADD CONSTRAINT "shift_close_adjustments_reason_check"
  CHECK (char_length("reason") >= 3 AND char_length("reason") <= 200);

-- Exclusiones GiST: dos turnos abiertos de la misma sede no pueden solaparse y
-- un responsable no puede estar en dos turnos abiertos solapados, ni siquiera
-- en sedes distintas. El rango es semiabierto: 10:00-12:00 y 12:00-14:00
-- conviven; 10:00-12:00 y 11:00-13:00 no. PostgreSQL es la autoridad: la API
-- mapea la violación 23P01 a 409.
CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE "shifts"
  ADD CONSTRAINT "shifts_no_establishment_overlap"
  EXCLUDE USING gist (
    "establishment_id" WITH =,
    tstzrange("starts_at", "ends_at", '[)') WITH &&
  )
  WHERE ("status" = 'open');

ALTER TABLE "shifts"
  ADD CONSTRAINT "shifts_no_responsible_overlap"
  EXCLUDE USING gist (
    "responsible_user_id" WITH =,
    tstzrange("starts_at", "ends_at", '[)') WITH &&
  )
  WHERE ("status" = 'open');

-- Reserva ↔ responsable del turno que cubría su franja al crearla.
ALTER TABLE "bookings"
  ADD COLUMN "responsible_admin_id" UUID;

ALTER TABLE "bookings"
  ADD CONSTRAINT "bookings_responsible_admin_id_fkey"
  FOREIGN KEY ("responsible_admin_id") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "bookings_establishment_id_responsible_admin_id_idx"
  ON "bookings"("establishment_id", "responsible_admin_id");

-- Cierre diario: agregado de turnos y ajustes del día. Las columnas nacen en 0
-- para los cierres históricos, que no tenían turnos.
ALTER TABLE "day_closes"
  ADD COLUMN "shifts_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "shifts_total_minor" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "shift_adjustments_minor" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "open_shifts_count" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "day_closes"
  ADD CONSTRAINT "day_closes_shift_totals_check"
  CHECK (
    "shifts_count" >= 0 AND
    "open_shifts_count" >= 0 AND
    "shifts_total_minor" >= 0
  );
