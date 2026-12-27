# Contrato de enlaces en correos transaccionales

- Estado: vigente
- Fecha: 2026-12-13
- Alcance: API (`MailerService`) → portal público (`cliente-cu-sitio`)
- ClickUp: `m3am` (FAQ en correos), `m3ar` (enlace de pago de reserva)

Los correos que envía la API llevan dos enlaces al portal público: las
**preguntas frecuentes** y, solo en reservas con pago pendiente, la **página de
pago de la reserva**. Este documento fija la ruta, la base configurable y las
reglas de seguridad que ambos cumplen.

## Rutas reales del portal

Verificadas en `cliente-cu-sitio` (`src/App.tsx`, grupo de rutas públicas):

| Enlace | Ruta | Pantalla |
| --- | --- | --- |
| FAQ | `/faq` | `FaqPage` (público, sin sesión) |
| Pago de reserva | `/pagar/reserva/:bookingId` | `PublicBookingPaymentPage` (público, valida UUID) |

No hay dominio productivo versionado en el repositorio del portal: todo el
contacto y las URLs salen de variables `VITE_*` en tiempo de build. Por eso la
base no se fija en el código y se resuelve en la API.

## Base configurable

| Variable | Uso | Valor por defecto |
| --- | --- | --- |
| `PORTAL_PUBLIC_URL` | Base del portal público para los enlaces de correo | — (vacía) |
| `WEB_APP_URL` | Base de la web app y respaldo cuando `PORTAL_PUBLIC_URL` está vacía | `http://localhost:5173` |

Resolución en `MailerService.portalBaseUrl()`: `PORTAL_PUBLIC_URL ?? WEB_APP_URL`.
Hoy el portal y el sitio público se sirven desde el mismo origen, así que con
`WEB_APP_URL` basta; `PORTAL_PUBLIC_URL` existe para un despliegue separado del
sitio público. En producción el valor debe ser el dominio real del portal
(`https://…`); esta API no inventa el dominio si falta.

Los enlaces se construyen con `new URL(ruta, base)`, con la ruta siempre
absoluta desde la raíz (`/faq`, `/pagar/reserva/<id>`), igual que el resto de
enlaces de los correos: la base aporta esquema, host y puerto, nunca una ruta.

## Qué enlace lleva cada correo

| Correo | Método | FAQ | Pago |
| --- | --- | --- | --- |
| Verificación de correo | `sendVerificationEmail` | Sí | No |
| Restablecer contraseña | `sendPasswordResetEmail` | Sí | No |
| Reserva confirmada | `sendBookingCreatedEmail` | Sí | No |
| Reserva cancelada | `sendBookingCancelledEmail` | Sí | No |
| Pago pendiente | `sendBookingPaymentLinkEmail` | Sí | Sí, si el id es un UUID |

El correo de pago solo se dispara para reservas `pending_payment` con método
`card` (`BookingNotificationsService.sendPaymentLinkEmail` / `notifyCreated`);
los demás métodos de pago reciben el correo de reserva confirmada y nunca un
enlace de pago.

## Reglas de seguridad

- **Solo ids opacos.** `portalBookingPaymentUrl` acepta únicamente ids con forma
  de UUID (misma validación que la pantalla pública, `UUID_PATTERN`). Cualquier
  otro valor devuelve `null`: el correo sale sin botón de pago y con el texto
  «Completa el pago desde el portal del establecimiento».
- **Sin datos de la reserva en la URL.** Ni código público, ni correo, ni monto,
  ni nombre: el enlace solo lleva el identificador. No se agregan parámetros de
  consulta ni fragmentos.
- **Sin destino elegible por el usuario.** La ruta es una constante del módulo
  (`email-links.ts`); la base sale de configuración. No hay redirect abierto ni
  parámetro `url`/`next` que un tercero pueda manipular.
- **Sin duplicados.** La FAQ aparece una sola vez por correo (una línea en el
  texto y un enlace en el HTML). El enlace de pago mantiene el formato que ya
  existía: una línea en el texto y el botón más la URL copiable en el HTML.

## Pruebas

```bash
npx jest test/unit/modules/auth/emails \
  test/unit/modules/auth/services/mailer.service.spec.ts \
  test/unit/config/env.spec.ts \
  test/unit/modules/bookings/booking-notifications.service.spec.ts
```

| Archivo | Cubre |
| --- | --- |
| `test/unit/modules/auth/emails/email-links.spec.ts` | Ruta de FAQ, id UUID, `null` para valores raros, URL sin query ni fragmento |
| `test/unit/modules/auth/emails/email-templates.spec.ts` | FAQ en texto y HTML, una sola vez, base del portal vs base del token |
| `test/unit/modules/auth/services/mailer.service.spec.ts` | FAQ en los tres correos de reserva, `PORTAL_PUBLIC_URL`, id inválido sin enlace, no duplicación |
| `test/unit/config/env.spec.ts` | `PORTAL_PUBLIC_URL` válida, vacía (no configurada) e inválida |

Las pruebas no envían correo ni llaman a SMTP: el transporte de nodemailer está
mockeado en `mailer.service.spec.ts`.

## Cambios que obligan a tocar este contrato

- Cambiar la ruta de FAQ o de pago en el portal (actualizar tabla y pruebas).
- Añadir un enlace nuevo a un correo (FAQ una vez, sin PII, id opaco).
- Servir el sitio público desde otro origen (definir `PORTAL_PUBLIC_URL` en
  despliegue y comprobar los enlaces de un correo real de staging).

## Pendiente

- Definir la base productiva real (`PORTAL_PUBLIC_URL` o `WEB_APP_URL`) en el
  entorno de despliegue; no está versionada aquí.
- SMTP no está configurado en el host de build: los correos solo se han
  ejercitado con mocks, nunca enviados.
