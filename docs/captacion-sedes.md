# Captación de sedes — formulario público `/unete`

Cierre del hueco de integración entre el sitio (`cliente-cu-integracion`,
`src/pages/public/JoinPage.tsx` + `src/public/joinLead.ts`) y esta API: el
formulario real ya tiene un destino configurable y la solicitud llega al buzón
de negocio.

## Endpoint

| Método | Ruta | Auth | Éxito |
|---|---|---|---|
| POST | `/api/v1/public/join-leads` | Pública (`@Public`) | `202` `{ message }` |

- Prefijo real: `API_PREFIX` (por defecto `api/v1`).
- Throttle: **5 envíos por minuto por IP** (`429` al superarlo). El límite
  global de `AppModule` sigue aplicando al resto de rutas.
- No toca base de datos: la solicitud se entrega por correo al buzón de negocio.
- CORS/CSRF: es una ruta pública sin cookies. El navegador manda `Origin`; el
  origen del sitio debe estar en `CORS_ORIGINS` o ser `WEB_APP_URL` (igual que
  el resto de rutas `POST`).

### Variables

| Variable | Dónde | Obligatoria | Uso |
|---|---|---|---|
| `VITE_JOIN_LEADS_ENDPOINT` | cliente (build) | sí, para habilitar el envío | URL absoluta: `https://<host>/api/v1/public/join-leads`. Si falta, el sitio ofrece correo/WhatsApp y **no** finge un envío. |
| `LEADS_NOTIFY_TO` | servidor | para que el endpoint acepte | Uno o varios correos separados por coma. Sin valor, la ruta responde `503 LEAD_NOTIFICATIONS_NOT_CONFIGURED`. |
| `LEADS_CONSENT_VERSION` | servidor | no (por defecto `0.1`) | Versión del aviso de tratamiento que la API acepta. |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_SECURE` / `SMTP_USER` / `SMTP_PASS` / `MAIL_FROM` | servidor | sí para entregar | Transporte existente (`MailerService`). Sin SMTP, `503`. |

Ninguna de las variables de servidor se expone al cliente: el destinatario lo
elige el despliegue, nunca el visitante.

## Cuerpo de la petición

Es el que produce `toJoinLeadPayload` del sitio, sin campos extra (la API usa
`whitelist` + `forbidNonWhitelisted`, así que un campo adicional es un `400`).

```json
{
  "businessName": "Canchas El Estadio",
  "city": "Medellín",
  "sports": ["futbol", "padel"],
  "contactName": "Ana Pérez",
  "contactEmail": "ana@sede.co",
  "contactPhone": "+57 300 111 2233",
  "consent": true,
  "consentVersion": "0.1",
  "source": "web:/unete"
}
```

| Campo | Regla |
|---|---|
| `businessName` | 2–120, sin caracteres de control |
| `city` | 2–80, sin caracteres de control |
| `sports` | 1–8 slugs de `futbol`, `futsal`, `microfutbol`, `padel`, `baloncesto`, `voleibol`, `tenis`, `natacion` |
| `contactName` | 2–120, sin caracteres de control |
| `contactEmail` | correo válido, ≤254, se normaliza a minúsculas |
| `contactPhone` | 7–40, dígitos y `+ ( ) - .` |
| `consent` | debe ser `true` |
| `consentVersion` | versión con formato `x.y` o `x.y.z`; debe coincidir con `LEADS_CONSENT_VERSION` |
| `source` | `esquema:/ruta`, p. ej. `web:/unete`, ≤80 |

```bash
curl -sS -X POST "$API_PUBLIC_URL/api/v1/public/join-leads" \
  -H 'Content-Type: application/json' \
  -H "Origin: $WEB_APP_URL" \
  --data @- <<'JSON'
{
  "businessName": "Canchas El Estadio",
  "city": "Medellín",
  "sports": ["futbol", "padel"],
  "contactName": "Ana Pérez",
  "contactEmail": "ana@sede.co",
  "contactPhone": "+57 300 111 2233",
  "consent": true,
  "consentVersion": "0.1",
  "source": "web:/unete"
}
JSON
```

Respuesta aceptada:

```json
{ "message": "Recibimos tu solicitud de sede. Te escribiremos al contacto que dejaste." }
```

## Errores

Formato `application/problem+json` (filtro global). El sitio muestra el mensaje
crudo y ofrece los canales de contacto cuando el estado no es 2xx.

| Estado | `code` | Cuándo |
|---|---|---|
| 400 | `VALIDATION_ERROR` | Cuerpo inválido; `details[]` trae campo y constraints |
| 400 | `CONSENT_VERSION_UNSUPPORTED` | `consentVersion` distinta de `LEADS_CONSENT_VERSION` |
| 429 | `RATE_LIMITED` | Más de 5 envíos por minuto desde la misma IP |
| 503 | `LEAD_NOTIFICATIONS_NOT_CONFIGURED` | Falta `LEADS_NOTIFY_TO` o el transporte SMTP |
| 503 | `LEAD_NOTIFICATION_FAILED` | El proveedor de correo rechazó el envío |

Un `503` **nunca** se acepta en silencio: la solicitud no se registró y el sitio
debe mostrar el error, no la pantalla de agradecimiento.

## Decisiones de implementación

- **Reutiliza el transporte existente.** `LeadsModule` importa `AuthModule` y usa
  `MailTransport.deliverStrict`, el mismo pool SMTP que los correos de auth y
  reservas (el transporte se extrajo de `MailerService` para compartirlo sin
  duplicarlo). `deliverStrict` no cae en la vista previa de desarrollo: sin
  `transporter` real lanza `503`.
- **Sin falsa entrega.** Ni el buzón ni el transporte se asumen: si faltan, el
  servicio falla antes de responder.
- **Consentimiento con versión.** El formulario envía `consentVersion` y la API
  la compara con la suya; al cambiar el aviso, ambos lados se actualizan juntos.
- **Antiabuso.** Throttle por IP, límites de longitud, un solo cuerpo JSON
  pequeño y deduplicación en memoria de 10 minutos: dos solicitudes idénticas
  seguidas no vuelven a enviar correo (la primera sí se entregó). Un envío
  fallido no se recuerda, así el reintento funciona.
- **Sin exposición de datos.** La respuesta es genérica (no repite la
  solicitud, ni el destinatario, ni identificadores). El correo y la IP se
  registran como HMAC (`emailHash`, `ipHash`), nunca en claro.
- **Inyección.** Los textos del visitante se escapan al armar el HTML del correo
  (`src/common/utils/html.util.ts`) y el asunto se colapsa a una línea para que
  no se puedan inyectar cabeceras.

## Pruebas

```bash
npx jest test/unit/modules/leads --runInBand
```

- `join-lead-notification.spec.ts`: contenido, escape de HTML y asunto en una
  línea.
- `join-leads.service.spec.ts`: destinatario de servidor, 503 sin
  configuración, versión de consentimiento, deduplicación, fallo de transporte
  y ausencia de PII en logs.
- `public-join-leads.controller.spec.ts`: HTTP real con el `ValidationPipe`
  global, la guarda `JwtAuthGuard` (la ruta sigue siendo pública), el cuerpo
  exacto del sitio, el rechazo de campos extra y el `429` por throttle.

Las pruebas usan un `MailerService` falso (`sendNotification: jest.fn()`): no se
envía ningún correo real ni hace falta SMTP. La suite e2e (`test/`) requiere
PostgreSQL y no cubre esta ruta.
