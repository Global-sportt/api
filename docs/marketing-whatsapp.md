# Marketing por WhatsApp (Maestro)

El Maestro define una plantilla publicitaria en el panel (título, mensaje y
banner) y la envía por WhatsApp a los clientes registrados. Todo el módulo es
de plataforma: permiso `marketing:manage` (solo `platform`, sensible).

## Plantilla de la vista

| Campo | Reglas | Variable de WhatsApp |
| --- | --- | --- |
| `title` | 3 a 80 caracteres | `{{1}}` del cuerpo |
| `message` | 10 a 800 caracteres | `{{2}}` del cuerpo |
| `bannerUrl` | URL `https` del dominio de imágenes configurado (`R2_PUBLIC_BASE_URL`) | cabecera de imagen |

El banner se sube con `POST /admin/marketing/uploads/banner`: la API firma una
URL `PUT` y el objeto queda bajo `marketing/banners/`. El mismo validador de
imágenes de las sedes aplica tipo (JPG, PNG o WebP) y tamaño máximo.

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
| `POST /admin/marketing/campaigns` | Crea un borrador con `title`, `message` y `bannerUrl`. |
| `PATCH /admin/marketing/campaigns/:campaignId` | Edita un borrador (solo `draft`; si ya salió responde `409 MARKETING_CAMPAIGN_LOCKED`). |
| `POST /admin/marketing/campaigns/:campaignId/send` | Envía la campaña a los clientes registrados. |
| `POST /admin/marketing/uploads/banner` | Firma la carga del banner. |

## Envío

- **Destinatarios**: usuarios activos con celular en su perfil. El número se
  normaliza a `57` + 10 dígitos (misma regla que el acceso por WhatsApp). Los
  números inválidos y los duplicados se cuentan como `skipped`.
- **Tope**: `MARKETING_MAX_RECIPIENTS` (por defecto 200) por envío. Si hay más
  clientes, el resultado lo avisa con `truncated: true`; el resto no se envía.
- **Concurrencia**: `MARKETING_SEND_CONCURRENCY` llamadas simultáneas a la Cloud
  API (por defecto 5).
- **Un solo envío**: la campaña pasa de `draft` a `sending` con una actualización
  condicional; una segunda petición simultánea responde `409
  MARKETING_ALREADY_SENT`. Al terminar queda `sent` si se entregó al menos un
  mensaje o `failed` si no se entregó ninguno.
- **Fallo por destinatario**: no corta el envío; se registra `marketing_delivery_failed`
  con el celular enmascarado y el mensaje nunca. El resultado devuelve `sent`,
  `failed` y `skipped`.
- El envío es síncrono dentro de la petición: el tope y la concurrencia lo
  mantienen dentro de un tiempo de respuesta razonable. Un envío masivo real
  necesitará una cola de salida (fuera del alcance actual).

## Pruebas

- `test/unit/modules/marketing/marketing.service.spec.ts`
- `test/unit/modules/auth/services/whatsapp.service.spec.ts`
- `test/unit/common/authz/permissions.spec.ts` y `permissions.drift.spec.ts`
- `test/unit/config/env.spec.ts`
