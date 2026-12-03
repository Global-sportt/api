# ADR-006 — Pago con tarjeta vía DaviPay y libro de liquidación

- Estado: aceptado
- Fecha: 2026-12-01

## Contexto

El método de pago `card` existía en el dominio pero nadie cobraba: la reserva se
creaba y quedaba `confirmed` sin que el dinero entrara en ningún lado. El
proveedor elegido es DaviPay (la marca con la que ePayco opera hoy).

El reparto tiene una forma concreta: el cliente paga **un solo cargo**, el
establecimiento recibe el valor completo de la reserva, la plataforma registra
su 2,65 % y la pasarela descuenta su comisión de ese total. Si la pasarela
descontara primero, la sede o la plataforma absorberían esa comisión.

## Decisión

### Hold antes de cobrar

Una reserva con `paymentMethod = card` nace en `pending_payment` con
`expires_at = now + CARD_HOLD_TTL_MINUTES` (20 min por defecto, configurable).
El hold ya estaba modelado (estado, expiración y exclusión de franjas), pero
ningún flujo lo producía; ahora la creación de la reserva lo escribe.

La reserva pasa a `confirmed` **solo** con una confirmación firmada del
proveedor. La transición se hace dentro de la transacción que ya bloquea la fila
(`SELECT ... FOR UPDATE`) y solo si la reserva sigue viva:

- Si está `pending_payment` y el hold no venció → `confirmed`.
- Si está `expired`, `cancelled` o el hold venció → **no se revive**. El pago se
  guarda como `paid_unmatched`: el dinero es real, la reserva está muerta y el
  registro queda visible para devolverlo.

### Total con tarjeta

```
total = (reserva × (1 + plataforma) + fijo × (1 + IVA)) / (1 − pasarela × (1 + IVA))
```

Con reserva de 100.000, 2,65 % de plataforma, 2,64 % + 690 de pasarela e IVA del
19 %: **total 106.827, plataforma 2.650, pasarela 4.177,18, sede 100.000**.

Todas las tasas salen de configuración (`PLATFORM_FEE_RATE`, `DAVIPAY_FEE_RATE`,
`DAVIPAY_FIXED_FEE_MINOR`, `DAVIPAY_IVA_RATE`). En COP el total se redondea al
peso, que es lo que el cliente paga de verdad.

### Idempotencia y datos de tarjeta

- `booking_payments.reference` es única y viaja como `invoice` al proveedor.
- `provider_transaction_id` es única: una confirmación repetida devuelve 200 con
  `alreadyProcessed: true` sin volver a escribir.
- La firma documentada (`sha256(customer_id ^ p_key ^ x_ref_payco ^
  x_transaction_id ^ x_amount ^ x_currency_code)`) se valida en tiempo constante
  antes de tocar la base.
- El formulario de la tarjeta lo renderiza el checkout del proveedor. Esta API
  no tiene columnas para PAN, vencimiento ni CVC y no guarda el payload crudo:
  solo los campos que el dominio necesita.

### Libro de liquidación

Cada pago guarda el desglose completo (reserva, plataforma, comisión estimada y
total) y la comisión **real** reportada por el proveedor cuando se importe su
archivo de liquidación. Los lotes de pago a la sede viven en `settlements` con
estado (`pending`/`paid`), fecha y referencia bancaria: la transferencia fuera de
banda deja de existir solo en una planilla.

Permisos nuevos: `payment:read` (owner, staff, platform) y `payment:settle`
(**solo platform**), porque el dinero lo recibe la plataforma y lo transfiere a
la sede.

### Pasarela detrás de una interfaz

`PaymentGateway` expone `createCheckoutSession` y `parseConfirmation`. La
implementación real usa la API REST de DaviPay (login Basic → token →
`/payment/session/create`). `MockDavipayGateway` solo sustituye la llamada de
red: firma y parseo son los mismos, así que los e2e prueban el protocolo real sin
depender del sandbox.

## Consecuencias

- El cobro con tarjeta ya no puede quedar confirmado sin dinero: la reserva es un
  hold y el webhook es la única puerta a `confirmed`.
- El pago de una reserva muerta no desaparece: queda `paid_unmatched` con su
  desglose, visible en el libro y en los totales de la sede.
- Crear una reserva con tarjeta cambia de comportamiento visible: antes nacía
  `confirmed`, ahora nace `pending_payment` con expiración. El portal debe
  mostrar el estado y el botón de pago.
- El recargo internacional del 0,8 % no entra en la fórmula: el `amount` se fija
  al crear la sesión, antes de que el cliente elija la franquicia. Queda
  configurable y, mientras no se cobre, `DAVIPAY_REJECT_INTERNATIONAL` rechaza
  las tarjetas que el cliente declare internacionales.
- Los pagos a la sede se registran, no se enrutan: no se usa `splitPayment`
  porque exige dar de alta cada sede como receptora en el proveedor.

## Alternativas descartadas

- **Dejar la reserva `confirmed` y llevar el pago aparte**: permite reservas
  confirmadas sin pagar y rompe la regla del contrato.
- **Revivir una reserva vencida al recibir el pago**: el horario pudo ocuparse;
  el dinero se devuelve, no se fuerza la reserva.
- **Guardar el payload crudo del webhook**: comodidad de soporte a cambio de
  almacenar PII y campos que no controlamos.
- **`splitPayment` desde el primer día**: obliga a que cada sede tenga cuenta de
  receptor en DaviPay; es una tarea operativa, no un cambio de código.
- **Recargo internacional dentro del total**: no se conoce la franquicia antes de
  crear la sesión.
