# Planes y suscripciones: contrato que consume el portal

Fecha: 13 de diciembre de 2026 · Repo: `cliente` (front) · API auditada: `Global-sportt/api`
`feature/cu-competencias` (integración de `cu-planes`, `cu-eventos` y `cu-suscripciones`
sobre `origin/develop`).

El portal no calcula precios ni estados de cobro: **todo lo que se muestra sale de la API**.
Cuando un endpoint no existe (404/501) o no declara soporte, la vista lo dice y no inventa
catálogo, precios ni consentimientos.

## 1. Estado real de la API hoy

| Endpoint | Estado | Uso en el portal |
| --- | --- | --- |
| `GET /establishments/:id/capabilities` | **Existe** (`establishment-capabilities.controller.ts`) | Plan activo y capacidades del panel (`useOwnerPlan`, `fetchVenueCapabilities`) |
| `GET /admin/plans` | Existe, solo staff | No se usa en el portal del dueño |
| `GET /public/plans` | **Existe** (`public-plans.controller.ts`) | Comparador público y del dueño (`fetchPlanCatalog`) |
| `GET /establishments/:id/subscription` | Existe con la forma propia del CU de suscripciones (ver §1.1) | Importe, fechas, historial |
| `POST /establishments/:id/subscription` | Existe: alta con sesión de checkout | Cambio de plan |
| `POST .../subscription/upgrade-quote` y `.../upgrade` | Existen: ascenso en dos pasos | Cambio de plan |
| `POST .../subscription/downgrade` | Existe: descenso al fin del ciclo | Cambio de plan |
| `POST .../subscription/consents`, `.../auto-charge-consent`, `.../payment-method` | Existen; `payment-method` responde 501 sin tokenización | Consentimientos |

Verificado el 13/12/2026 sobre el árbol integrado: el CU de suscripciones **sí** publica
controladores (`subscriptions.controller.ts`, `public-plans.controller.ts`); el catálogo
público ya responde con la forma de §2.

### 1.1 Divergencia conocida en `GET /establishments/:id/subscription`

La ruta existe, pero su respuesta es la del CU de suscripciones
(`SubscriptionView` en `src/modules/subscriptions/subscriptions.types.ts`), no la de §3:

- `status` usa `none` \| `pending_payment` \| `active` \| `paused` \| `expired`; el portal
  espera `active` \| `paused` \| `past_due` \| `cancelled`.
- No trae `plan: { id, name }`, `amountMinor`, `startedAt`, `paymentMethod`, `history`;
  trae `planId`, `planName`, `priceMinor`, `periods`, `latestCharge`, `effectivePlanId`.
- Las rutas de pausa, reactivación y `POST .../subscription/checkout` **no existen**: el
  CU modela la pausa como consecuencia de un rechazo definitivo y el checkout como
  `POST .../subscription` o `.../payment-session`.

Por eso `fetchVenueSubscription` no debe habilitarse todavía: con esta forma responde 502
`SUBSCRIPTION_CONTRACT_INVALID`. El catálogo (§2) y las capacidades ya son integrables.

## 2. Catálogo público — `GET /public/plans`

Anónimo (sin sesión), para el sitio `m3af`. Misma forma que
`GET /subscriptions/plans` en lo público, sin datos internos:

```json
{
  "currency": "COP",
  "periodicities": ["monthly", "quarterly", "yearly"],
  "plans": [
    {
      "id": "basic",
      "name": "Básico",
      "prices": { "monthly": "4999000", "quarterly": "13497000", "yearly": "49990000" },
      "benefits": [{ "capability": "eventos.gestionar", "label": "Crear competencias, inscripciones y tablas de posiciones" }]
    },
    {
      "id": "free",
      "name": "Gratuito",
      "prices": null,
      "benefits": []
    }
  ]
}
```

- Solo publica la **oferta activa**: los planes del catálogo comercial que existen en la
  base. Un plan creado a mano sin precio no se publica; no se inventan importes.
- `prices` va por periodicidad en la unidad mínima, como string; `null` en Free (no se cobra).
- `benefits` son las prestaciones públicas de `plan_benefits` (capacidad + texto visible).
- **No** incluye `tier`, `limits`, `checkout`, datos de sede, suscripciones ni consentimientos.
- El resto de rutas del módulo sigue privada: `GET /subscriptions/plans`, `GET /admin/plans`
  y `GET /establishments/:id/subscription` responden 401 sin sesión.

**Adaptación pendiente en el portal (`cliente-cu-planes`).** Su
`src/api/subscriptions.ts` espera la forma anterior (`priceMinor`, `periodicity`,
`checkout.supported`). Con este contrato debe mapear: `prices.monthly → priceMinor`,
`periodicity: 'monthly'`, `benefits` tal cual y `checkout.supported: false`
(no hay URL hospedada de suscripción ni tokenización verificada en DaviPay, §5).

## 3. Suscripción de la sede — `GET /establishments/:id/subscription`

```json
{
  "id": "sub-1",
  "plan": { "id": "basic", "name": "Básico" },
  "status": "active",
  "amountMinor": "4999000",
  "currency": "COP",
  "periodicity": "monthly",
  "startedAt": "2026-11-01T12:00:00.000Z",
  "currentPeriodStart": "2026-12-01T12:00:00.000Z",
  "currentPeriodEnd": "2027-01-01T12:00:00.000Z",
  "nextChargeAt": "2027-01-01T12:00:00.000Z",
  "pausedAt": null,
  "paymentMethod": { "brand": "visa", "last4": "4242", "expMonth": 8, "expYear": 2029 },
  "consents": { "savedCard": true, "autoCharge": true },
  "history": [
    {
      "id": "h1",
      "type": "plan_change",
      "at": "2026-12-02T12:00:00.000Z",
      "fromPlanId": "free",
      "toPlanId": "basic",
      "amountMinor": "4999000",
      "currency": "COP"
    }
  ]
}
```

- `status`: `active` | `paused` | `past_due` | `cancelled`.
- `history[].type`: `created` | `plan_change` | `paused` | `resumed` | `cancelled`; el portal
  ordena de más reciente a más antiguo y traduce los identificadores con el catálogo.
- `paymentMethod` es **siempre enmascarado** (`brand` + `last4` de 4 dígitos). Cualquier otro
  formato se descarta; el portal nunca recibe el número completo.
- `amountMinor`, `currency`, `periodicity`, `startedAt`, `plan.id`, `plan.name` y `status` son
  obligatorios: si faltan, `SUBSCRIPTION_CONTRACT_INVALID` (502).

## 4. Cambios de plan, pausa y reactivación

`POST /establishments/:id/subscription/plan` con `{ "planId": "premium" }`,
`POST .../subscription/pause` y `POST .../subscription/resume` con cuerpo `{}`.

Los tres responden **la suscripción completa** con la misma forma del punto 3; el portal la usa
como verdad y refresca la caché. El cliente no calcula prorrateos ni importes.

## 5. Checkout — `POST /establishments/:id/subscription/checkout`

```json
{
  "planId": "premium",
  "consents": { "savedCard": true, "autoCharge": false }
}
```

Respuesta `201`: `{ "checkoutUrl": "https://..." }`.

- El portal **no captura datos de tarjeta**: redirige al checkout hospedado de la pasarela.
- Solo se envían los consentimientos que la API declara soportar y que el usuario marcó; son dos
  casillas independientes (guardar tarjeta / cobro automático revocable).
- `checkoutUrl` debe ser `http(s)` y sin credenciales embebidas; si no,
  `SUBSCRIPTION_CHECKOUT_URL_INVALID` y no se navega.
- Sin `checkout.supported` la vista muestra el aviso y no hay botón de pago: no se simula ningún
  cobro.

## 6. Flujo de pago de reservas (ya implementado)

`/pagar/reserva/:bookingId` es el checkout del jugador y `/reservas/:bookingId` el retorno de
DaviPay (`WEB_APP_URL/reservas/:id`). El estado se lee de la API y se clasifica en
`src/lib/paymentReturn.ts`:

| Estado de la reserva | Estado del retorno |
| --- | --- |
| `confirmed`, `checked_in`, `completed` con `paymentMethod: card` | `paid` |
| `pending_payment` con `paymentMethod: card` | `pending` (refresco cada 3 s) |
| `cancelled`, `expired` con `paymentMethod: card` | `failed` |
| cualquier otro caso (efectivo, `no_show`) | `unavailable` |

El `bookingId` de la URL solo se acepta como UUID; un enlace manipulado no puede declarar el pago
como exitoso y los enlaces internos se arman con el id validado.

## 7. Aviso de mejora de plan en el panel

`upgradeBannerVisible` (`src/lib/plans.ts`) muestra el aviso **solo** si el plan activo es `free`
y la sede no tiene promociones vigentes (`activePromotions === 0`). El identificador se compara
con el id estable del plan, nunca con el nombre visible.
