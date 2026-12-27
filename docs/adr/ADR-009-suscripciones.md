# ADR-009 — Suscripciones comerciales de la sede

- Estado: propuesto
- Fecha: 2026-12-13

## Contexto

Las sedes necesitan contratar un plan de pago, promoverlo o bajarlo sin
duplicar el catálogo de planes ni inventar contratos del proveedor de pagos.
El checkout DaviPay ya verificado en este repositorio solo expone dos
operaciones: crear una sesión de checkout y confirmar el pago por webhook
firmado. No hay cargo recurrente ni tokenización en ese contrato.

## Decisión

1. **Un plan vigente por sede.** `subscriptions.establishment_id` es único.
   El histórico vive en `subscription_periods`, `subscription_charges`,
   `subscription_quotes` y `subscription_events`.
2. **No duplicar el CU de planes.** `plan_id` usa los identificadores
   `free`/`basic`/`premium` del catálogo de planes. Este CU aporta precio por
   periodicidad y límites comerciales; no reescribe `establishments.plan_id`
   ni las capacidades, que siguen siendo autoridad de aquel CU.
3. **Cobro por período con la sesión existente.** Cada período abre una sesión
   de checkout; el dinero y el plan solo cambian con un webhook confirmado.
   Sin tokenización verificada no existe cargo server-side: el endpoint de
   método de pago responde 501 en lugar de inventar una llamada.
4. **Idempotencia por construcción.** Período único por `(suscripción,
   inicio)`, cargo automático único por `(período, intento)` y transacción
   única por cargo. La API reserva cada intento antes de abrir un checkout de renovación.
   Un rechazo permite reintentar después de 24 horas, dentro de la gracia.
5. **Estados.** El propietario conserva los beneficios durante 168 horas tras el
   vencimiento. Un pago verificado reactiva el plan. Cancelar en gracia cierra
   el período sin cobrarlo.
6. **Consentimientos separados.** El cobro automático es revocable y se guarda
   en la suscripción; almacenar referencia tokenizada o dígitos enmascarados
   exige otro consentimiento, y revocarlo borra el dato.
7. **Ascenso en dos pasos.** La cotización prorratea el resto del ciclo y no
   cobra; la activación exige `confirmed: true` y el plan se aplica al
   confirmarse el pago. El descenso se programa para el fin del ciclo pagado.

## Consecuencias

- Las FK a `establishments` y `users` se declararon a mano mientras los CU de
  planes y eventos no estaban integrados. Con la integración cerrada, el
  esquema las modela (`Subscription.establishment`, consentimientos y bitácora
  con `User`) y `check-migration-drift.sh` queda sin deriva.
- La activación sincroniza `establishments.plan_id` en la misma transacción que
  el webhook. Un pago confirmado enciende el plan contratado. Al vencer la
  gracia o cancelar pasa a `free`. Un
  cobro `pending`/`paid_unmatched` no lo toca. El trigger de `plans` invalida la
  caché de capacidades, así que `eventos.gestionar` se enciende o apaga en la
  siguiente petición.
- La deduplicación de consentimientos vigentes vive en la migración
  `20261214220000_subscription_consent_single_active`: cierra las filas
  sobrantes con el `revoked_at` de la concesión que las sustituyó y deja
  `revoked_by_user_id` en `NULL`. Un cierre automático no es una revocación
  hecha por una persona y no se le atribuye; ese campo solo lo rellena el
  servicio cuando revoca un usuario.
- El proceso interno comprueba vencimientos al arrancar y cada hora.
  Consultar [Operación de facturación](../operacion-facturacion.md) para la configuración,
  los controles financieros y la recuperación.
- Los precios y límites del catálogo son valores iniciales en código; Negocio
  debe confirmarlos.
