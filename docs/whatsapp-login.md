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

- Acepta 10 dígitos, el indicativo (`+57 300 123 4567`) o el prefijo
  internacional (`0057 300...`); se normaliza a `57` + 10 dígitos. Un número
  que no sea celular colombiano (p. ej. una cédula) es 400 `VALIDATION_ERROR`.
- Responde `202 { "message": "…" }` **siempre**, exista o no una cuenta con
  ese celular, con el mismo cuerpo y en el mismo tiempo: la búsqueda de la
  cuenta, el hash, el registro y el envío corren **después de responder**. Un
  número desconocido no deja fila ni recibe mensaje, y tampoco puede
  distinguirse por el estado, la forma de la respuesta o la latencia.
- Solo se emite código y se envía el mensaje cuando el celular pertenece a una
  cuenta **activa y única** (`profiles.phone` se compara en formato canónico
  `57` + 10 dígitos; un número de otro país no coincide por compartir los
  últimos diez dígitos). Si dos cuentas activas comparten el celular no se elige
  una al azar: no se emite código.
- El código queda ligado a la cuenta resuelta al pedirlo
  (`phone_login_codes.user_id`).
- Un envío nuevo invalida el código anterior del mismo celular. La
  comprobación de la ventana de reenvío (60 s), el tope de códigos por celular y
  la invalidación ocurren dentro de un bloqueo por celular
  (`pg_advisory_xact_lock`), así que dos solicitudes simultáneas no dejan dos
  códigos vigentes ni duplican mensajes.
- Tope de códigos por celular: `WHATSAPP_PHONE_CODE_MAX` (5) en
  `WHATSAPP_PHONE_CODE_WINDOW_MINUTES` (60). Al superarlo no se crea ni se envía
  nada y la respuesta sigue siendo el mismo 202.
- Límite: 5 solicitudes por minuto e IP (`@Throttle`).
- Con `AUTH_DEV_EXPOSE_TOKENS=true` (nunca en producción) la respuesta incluye
  `dev.code` con la **misma forma para cualquier celular**, aunque el número no
  tenga cuenta; sirve a pruebas locales y e2e.
- Si el envío falla después de responder (proveedor 502/503 o timeout), se
  registra `whatsapp_login_delivery_failed` con el celular enmascarado y el
  código recién creado se invalida.

## 2. Validar el código — `POST /api/v1/auth/whatsapp/verify`

```json
{ "phone": "3001234567", "code": "123456", "client": "mobile" }
```

- Antes de comparar el código, reserva el intento con una escritura condicional
  (`attempts < WHATSAPP_CODE_MAX_ATTEMPTS`): el tope y el incremento son
  atómicos, así que dos peticiones no gastan el mismo intento. El quinto intento
  todavía se admite si es correcto; tras cinco fallos hay que pedir otro código.
- Antes de verificar cuenta los eventos `phone_login_failed` del celular en
  `WHATSAPP_PHONE_FAILURE_WINDOW_MINUTES` (15) —de todos sus códigos, no solo
  del vigente—: al llegar a `WHATSAPP_PHONE_FAILURE_MAX` (10) responde
  `429 WHATSAPP_PHONE_BLOCKED` sin comparar el código.
- Valida el código vigente del celular. Si es correcto lo consume y abre la
  sesión igual que `POST /auth/login`: cookies httpOnly + CSRF para la web y
  `refreshToken` en el cuerpo para la app (`client: "mobile"`, que el servidor
  solo acepta si la petición no viene de un navegador).
- La cuenta es la guardada en el código (`user_id`): se carga y se exige activa
  y con correo verificado. Un código anterior a esta vinculación no sirve.
- El perfil debe conservar el mismo celular canónico con el que se emitió el
  código: si administración cambia o borra `profiles.phone` después, el canje
  responde `401 WHATSAPP_CODE_INVALID`. No hay revocación automática de códigos
  pendientes al editar el perfil; la comprobación se hace al canjear.
- `401 WHATSAPP_CODE_INVALID`: código inexistente, vencido, ya usado o con los
  intentos agotados. Cada fallo registra `phone_login_failed`.
- `403 ACCOUNT_SUSPENDED` / `EMAIL_NOT_VERIFIED`: la cuenta dejó de ser
  válida o sigue sin verificar el correo (misma regla que el login con
  contraseña).
- Límite: 10 intentos por minuto e IP, además del tope por celular.
- El bloqueo por celular solo afecta este canal: el titular conserva el acceso
  con contraseña, aunque un tercero que conozca el número puede bloquear el
  acceso por WhatsApp durante la ventana.

`GET /auth/providers` publica `whatsapp: true` cuando el envío está configurado.

## Configuración

| Variable | Uso |
| --- | --- |
| `WHATSAPP_ENABLED` | Enciende el envío real (por defecto `false`). |
| `WHATSAPP_API_BASE_URL` | Base de la Cloud API (`https://graph.facebook.com/v20.0`). |
| `WHATSAPP_PHONE_NUMBER_ID` | Id del número emisor. |
| `WHATSAPP_ACCESS_TOKEN` | Token de la app con permiso `whatsapp_business_messaging`. |
| `WHATSAPP_TEMPLATE_NAME` | Plantilla aprobada con el código como `{{1}}` del cuerpo. Obligatoria en producción con `WHATSAPP_ENABLED=true`; vacía en desarrollo = texto libre (solo dentro de una ventana de servicio abierta). |
| `WHATSAPP_TEMPLATE_HAS_BUTTON` | `true` si la plantilla trae botón de copiar o autocompletar código: el mismo código se envía también en el componente `button` (`sub_type: url`, `index: 0`). Exige `WHATSAPP_TEMPLATE_NAME`. |
| `WHATSAPP_TEMPLATE_LANGUAGE` | Idioma de la plantilla (`es`). |
| `WHATSAPP_TIMEOUT_MS` | Tiempo máximo de la llamada al proveedor (5000). |
| `WHATSAPP_CODE_TTL_MINUTES` | Vigencia del código (15; 1 a 60). |
| `WHATSAPP_CODE_MAX_ATTEMPTS` | Intentos fallidos permitidos por código (5; 1 a 10). |
| `WHATSAPP_PHONE_CODE_MAX` | Códigos que se pueden emitir por celular en la ventana (5). |
| `WHATSAPP_PHONE_CODE_WINDOW_MINUTES` | Ventana del tope de códigos por celular (60). |
| `WHATSAPP_PHONE_FAILURE_MAX` | Verificaciones fallidas por celular antes de `429` (10). |
| `WHATSAPP_PHONE_FAILURE_WINDOW_MINUTES` | Ventana del tope de fallos por celular (15). |

Con `WHATSAPP_ENABLED=true` el arranque exige las dos credenciales y una base
`https`. Sin configuración: en desarrollo se registra `whatsapp_preview` en el
log (con el texto del mensaje) y en producción el envío real falla con
`503 WHATSAPP_NOT_CONFIGURED` (lo registra el envío en segundo plano; la
respuesta del endpoint sigue siendo 202). Un rechazo o un timeout del proveedor
responde internamente `502 WHATSAPP_DELIVERY_FAILED` y el código recién creado
se invalida.

## Notas de operación

- En los envíos reales el código y el celular nunca se registran en claro: los
  logs usan `maskPhoneSuffix` (últimos 4 dígitos) y `auth_events` guarda
  `identifier_hash`. **Excepción**: sin configuración de WhatsApp y fuera de
  producción, la vista previa `whatsapp_preview` registra el texto completo del
  mensaje, incluido el código, para pruebas locales.
- Formato canónico del celular: `57` + 10 dígitos. La búsqueda normaliza los
  formatos escritos en el perfil (`300 123 4567`, `+57 300...`, `0057 300...`);
  los números de otros países no participan. Se recomienda guardar el formato
  canónico en las cargas administrativas.
- El acceso por WhatsApp prueba la posesión del celular, pero el perfil debe
  tenerlo cargado. Hoy `PATCH /me` no edita `phone`: se carga en el perfil por
  datos/administración.
- La lógica vive en `src/modules/auth/services/whatsapp-login.service.ts`
  (pasos y reglas), `whatsapp.service.ts` (transporte y cuerpo del mensaje) y
  `whatsapp-auth.controller.ts` (rutas). Si se cambia de proveedor, solo se
  adapta `WhatsAppService`.

