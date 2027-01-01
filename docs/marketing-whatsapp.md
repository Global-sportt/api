# Marketing por WhatsApp (Maestro)

El Maestro define una plantilla publicitaria en el panel (título, mensaje y
banner) y la envía por WhatsApp a los clientes registrados. Todo el módulo es
de plataforma: permiso `marketing:manage` (solo `platform`, sensible).

## Plantilla de la vista

| Campo | Reglas | Variable de WhatsApp |
| --- | --- | --- |
| `title` | 3 a 80 caracteres; sin saltos de línea, tabuladores ni más de 4 espacios seguidos | `{{1}}` del cuerpo |
| `message` | 10 a 800 caracteres; sin saltos de línea, tabuladores ni más de 4 espacios seguidos | `{{2}}` del cuerpo |
| `bannerUrl` | URL `https` del dominio de imágenes configurado (`R2_PUBLIC_BASE_URL`) | cabecera de imagen |

Las restricciones de `title` y `message` son las de los parámetros de texto de
la plantilla de WhatsApp: la Cloud API rechaza saltos de línea, tabuladores y
más de cuatro espacios seguidos, y un rechazo dejaría la campaña fallida sin
poder editarse. El `PATCH` rechaza con 400 un `null` explícito en cualquiera de
los tres campos (solo omite los ausentes).

El banner se sube con `POST /admin/marketing/uploads/banner`: la API firma una
URL `PUT` y el objeto queda bajo `marketing/banners/`. Se acepta JPG o PNG y
hasta **5 000 000 bytes** (el límite de imagen de WhatsApp, inferior al
tope general del almacenamiento de imágenes), tanto al validar `sizeBytes` como
en `maxBytes` de la URL firmada. WebP no se admite para el banner.

## Audiencia

La campaña y el envío aceptan `audience` con ciudad (código DIVIPOLA) y rango
de edad, ambos opcionales:

```json
{ "audience": { "cityCode": "05001", "minAge": 18, "maxAge": 30 } }
```

| Combinación | Destinatarios |
| --- | --- |
| Sin ciudad ni edades (`{}` o `audience` vacía) | Todos los clientes registrados con celular. |
| `cityCode` | Los clientes de esa ciudad. |
| `minAge` / `maxAge` (uno o ambos) | Los clientes dentro del rango de edad. |
| `cityCode` + edades | La ciudad y el rango a la vez. |

- `cityCode` debe existir en el catálogo DIVIPOLA (`GET /auth/residence-cities`);
  la API resuelve `cityName`. El filtro usa `profiles.residence_city_code` y,
  si el perfil no trae código, el nombre de la ciudad sin distinguir mayúsculas.
- `minAge` y `maxAge` van de 13 a 100, son inclusivos y `minAge` no puede
  superar a `maxAge`. La edad se calcula con `profiles.birth_date` y el día UTC
  actual; los perfiles sin fecha de nacimiento quedan fuera de un rango de edad.
  El 29 de febrero se ajusta al último día del mes de destino (28 de febrero en
  años no bisiestos).
- `null` (o vacío) limpia el filtro. En `PATCH` la audiencia reemplaza la
  completa; si se omite, se conserva la guardada.
- `POST /admin/marketing/audience/preview` mide la audiencia con los mismos
  filtros y el mismo tope que el envío: devuelve `recipients`, `skipped`,
  `truncated` y `maxRecipients`. El tope cuenta **destinatarios válidos y
  únicos**: los celulares inválidos o repetidos se omiten (`skipped`) y no
  consumen cupo, y `truncated` solo es `true` si existe otro cliente válido
  además del tope.

## Plantilla aprobada de WhatsApp

Las campañas usan **siempre** una plantilla aprobada: un mensaje publicitario
inicia la conversación y WhatsApp no entrega texto libre fuera de una ventana
de servicio abierta. La plantilla debe estar creada y aprobada en la consola de
WhatsApp Business con esta forma:

- **Cabecera**: imagen (`IMAGE`).
- **Cuerpo**: dos variables, `{{1}}` para el título y `{{2}}` para el mensaje.

Configuración:

```
WHATSAPP_ENABLED=true
WHATSAPP_MARKETING_TEMPLATE_NAME=promocion_global_sport
WHATSAPP_MARKETING_TEMPLATE_LANGUAGE=es
```

Sin `WHATSAPP_ENABLED=true` o sin nombre de plantilla el envío responde `503`
(`WHATSAPP_NOT_CONFIGURED` o `MARKETING_TEMPLATE_NOT_CONFIGURED`) y la campaña
no se marca como enviada.

## Endpoints

| Método y ruta | Uso |
| --- | --- |
| `GET /admin/marketing/campaigns` | Lista las últimas 50 campañas con su estado y resultado. |
| `GET /admin/marketing/campaigns/:campaignId` | Detalle de una campaña. |
| `POST /admin/marketing/campaigns` | Crea un borrador con `title`, `message`, `bannerUrl` y `audience` opcional. |
| `PATCH /admin/marketing/campaigns/:campaignId` | Edita un borrador: la escritura también exige `draft`, así que si el envío lo reclamó antes responde `409 MARKETING_CAMPAIGN_LOCKED`. |
| `POST /admin/marketing/campaigns/:campaignId/send` | Envía la campaña; el cuerpo admite `audience` para elegir con qué audiencia sale (si se omite, la guardada). |
| `POST /admin/marketing/campaigns/:campaignId/resume` | Reanuda un envío interrumpido (`sending`): toma la concesión si está libre o vencida y despacha solo pendientes (`409 MARKETING_NOT_IN_PROGRESS` si no está en envío; `409 MARKETING_SEND_IN_PROGRESS` si otro despacho tiene la concesión vigente). |
| `POST /admin/marketing/audience/preview` | Cuenta los clientes que recibirían la campaña con la audiencia indicada. |
| `POST /admin/marketing/uploads/banner` | Firma la carga del banner (hasta 5 000 000 bytes). |

## Envío

- **Destinatarios**: usuarios activos con celular en su perfil que cumplen la
  audiencia (ciudad y rango de edad). El número se normaliza a `57` + 10 dígitos
  (misma regla que el acceso por WhatsApp). Los números inválidos y los
  duplicados se cuentan como `skipped` y no consumen el tope.
- **Tope**: `MARKETING_MAX_RECIPIENTS` (por defecto 200) por envío. Si hay más
  clientes válidos, el resultado lo avisa con `truncated: true`; el resto no se
  envía.
- **Concurrencia**: `MARKETING_SEND_CONCURRENCY` llamadas simultáneas a la Cloud
  API (por defecto 5).
- **Un solo envío, con instantánea**: la campaña se reclama en una transacción
  con bloqueo de fila (`SELECT ... FOR UPDATE`): se lee la versión vigente, se
  fija la audiencia y se crean las entregas pendientes. Un `PATCH` confirmado
  justo antes del claim no se pisa ni deja contenido viejo en el despacho; una
  segunda petición simultánea responde `409 MARKETING_ALREADY_SENT`. Al
  terminar queda `sent` si se entregó al menos un mensaje o `failed` si no se
  entregó ninguno.
- **Entregas por destinatario**: `marketing_campaign_deliveries` guarda un
  celular por fila con estado `pending`, `sending`, `sent` o `failed`. Cada
  entrega se reclama con una escritura condicional antes de enviar y solo se
  cierra si sigue en `sending`, así que dos despachos no envían dos veces al
  mismo destinatario ni se pisan el resultado.
- **Concesión exclusiva**: al reclamar la campaña se guarda
  `dispatch_lease_id` y `dispatch_lease_expires_at`; el despacho renueva la
  concesión antes de cada entrega (vence a los 2 minutos sin actividad). Solo
  el dueño vigente cierra entregas y finaliza la campaña; si otro despacho la
  toma, este se detiene sin escribir (`409 MARKETING_SEND_IN_PROGRESS`).
- **Envío interrumpido o parcial**: si el proceso se cae a mitad del despacho,
  la campaña queda en `sending` y la concesión expira. `POST .../resume` toma
  la concesión y despacha solo las entregas `pending`; las ya `sent` no se
  repiten y las que quedaron en `sending` se cierran como `failed` (resultado
  incierto: no se reenvían). Si al cerrar aún quedan `pending` (por ejemplo,
  una entrega que no se pudo reclamar), la campaña **sigue en `sending`** y la
  concesión se libera para poder reanudarla; nunca vuelve a `draft`. El
  truncamiento calculado al reclamar (`truncated`) se guarda en la campaña y
  `resume` devuelve el mismo valor.
- **Fallo por destinatario**: no corta el envío; se registra `marketing_delivery_failed`
  con el celular enmascarado y el mensaje nunca. El resultado devuelve `sent`,
  `failed` y `skipped`.
- El envío es síncrono dentro de la petición: el tope y la concurrencia lo
  mantienen dentro de un tiempo de respuesta razonable. Un envío masivo real
  necesitará una cola de salida (fuera del alcance actual).

## Pruebas

- `test/unit/modules/marketing/marketing.service.spec.ts`
- `test/unit/modules/marketing/dto/marketing-campaign.dto.spec.ts`
- `test/unit/modules/uploads/uploads.service.spec.ts`
- `test/unit/modules/auth/services/whatsapp.service.spec.ts`
- `test/unit/common/authz/permissions.spec.ts` y `permissions.drift.spec.ts`
- `test/unit/config/env.spec.ts`
