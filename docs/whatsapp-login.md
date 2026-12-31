# Acceso con código por WhatsApp

Dos endpoints públicos permiten iniciar sesión con el celular y un código de
un solo uso enviado por WhatsApp. El código vive en `phone_login_codes` con
hash argon2, vence a los **15 minutos** (`WHATSAPP_CODE_TTL_MINUTES`), sirve una
sola vez y admite `WHATSAPP_CODE_MAX_ATTEMPTS` intentos fallidos (5 por defecto)
antes de exigir uno nuevo.

## 1. Enviar el código — `POST /api/v1/auth/whatsapp/code`

Recibe **solo el celular**: cualquier otro campo se rechaza con 400
(`forbidNonWhitelisted`).

```json
{ "phone": "3001234567" }
```

- Acepta 10 dígitos o el número con indicativo (`+57 300 123 4567`); se
  normaliza a `57` + 10 dígitos. Un número que no sea celular colombiano
  (p. ej. una cédula) es 400 `VALIDATION_ERROR`.
- Responde `202 { "message": "…" }` siempre, exista o no una cuenta con ese
  celular, para no revelar cuentas ni permitir mensajes a terceros.
- Solo se crea código y se envía el mensaje cuando el celular pertenece a una
  cuenta **activa** (`profiles.phone`, comparando los últimos 10 dígitos).
- Un envío nuevo invalida el código anterior del mismo celular. Si el código
  vigente se creó hace menos de 60 s, el reenvío no gasta otro mensaje.
- Límite: 5 solicitudes por minuto e IP (`@Throttle`).
- Con `AUTH_DEV_EXPOSE_TOKENS=true` (nunca en producción) la respuesta incluye
  `dev.code` para pruebas locales y e2e.

## 2. Validar el código — `POST /api/v1/auth/whatsapp/verify`

```json
{ "phone": "3001234567", "code": "123456", "client": "mobile" }
```

- Valida el código vigente del celular. Si es correcto lo consume y abre la
  sesión igual que `POST /auth/login`: cookies httpOnly + CSRF para la web y
  `refreshToken` en el cuerpo para la app (`client: "mobile"`, que el servidor
  solo acepta si la petición no viene de un navegador).
- `401 WHATSAPP_CODE_INVALID`: código inexistente, vencido, ya usado o con los
  intentos agotados. Cada fallo suma un intento y registra `phone_login_failed`.
- `403 ACCOUNT_SUSPENDED` / `EMAIL_NOT_VERIFIED`: la cuenta dejó de ser
  válida o sigue sin verificar el correo (misma regla que el login con
  contraseña).
- Límite: 10 intentos por minuto e IP.

`GET /auth/providers` publica `whatsapp: true` cuando el envío está configurado.

## Configuración

| Variable | Uso |
| --- | --- |
| `WHATSAPP_ENABLED` | Enciende el envío real (por defecto `false`). |
| `WHATSAPP_API_BASE_URL` | Base de la Cloud API (`https://graph.facebook.com/v20.0`). |
| `WHATSAPP_PHONE_NUMBER_ID` | Id del número emisor. |
| `WHATSAPP_ACCESS_TOKEN` | Token de la app con permiso `whatsapp_business_messaging`. |
| `WHATSAPP_TEMPLATE_NAME` | Plantilla aprobada con el código como `{{1}}` del cuerpo. Vacía = texto libre (solo dentro de una ventana de servicio abierta). |
| `WHATSAPP_TEMPLATE_LANGUAGE` | Idioma de la plantilla (`es`). |
| `WHATSAPP_TIMEOUT_MS` | Tiempo máximo de la llamada al proveedor (5000). |
| `WHATSAPP_CODE_TTL_MINUTES` | Vigencia del código (15; 1 a 60). |
| `WHATSAPP_CODE_MAX_ATTEMPTS` | Intentos fallidos permitidos (5; 1 a 10). |

Con `WHATSAPP_ENABLED=true` el arranque exige las dos credenciales y una base
`https`. Sin configuración: en desarrollo se registra `whatsapp_preview` en el
log (con el texto del mensaje) y en producción el envío responde
`503 WHATSAPP_NOT_CONFIGURED`. Un rechazo o un timeout del proveedor responde
`502 WHATSAPP_DELIVERY_FAILED` y el código recién creado se invalida.

## Notas de operación

- El código y el celular nunca se registran en claro en los logs de envío
  (`maskPhoneSuffix` deja los últimos 4 dígitos) ni en `auth_events`
  (`identifier_hash`).
- El acceso por WhatsApp prueba la posesión del celular, pero el perfil debe
  tenerlo cargado. Hoy `PATCH /me` no edita `phone`: se carga en el perfil por
  datos/administración.
- La lógica vive en `src/modules/auth/services/whatsapp-login.service.ts`
  (pasos y reglas) y `whatsapp.service.ts` (transporte y cuerpo del mensaje).
  Si se cambia de proveedor, solo se adapta `WhatsAppService`.
