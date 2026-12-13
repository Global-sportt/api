-- El cobro con tarjeta de una inscripción que no concilia (la inscripción ya
-- estaba confirmada por un pago manual o cancelada) necesita un estado propio
-- para quedar marcado para revisión: `paid` liquidaba un cobro que no
-- corresponde a ninguna inscripción y `pending` lo confundía con un intento
-- todavía abierto, que es justo el que emite el aviso una sola vez.
ALTER TYPE "RegistrationPaymentStatus" ADD VALUE 'paid_unmatched';
