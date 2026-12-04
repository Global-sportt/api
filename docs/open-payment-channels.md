# Canales de pago — decisiones abiertas (post PR recordatorio / enlace)

Documento para cerrar comentarios **advisory** de CodeRabbit sin bloquear merge. Lo implementado en código está en tests y en este PR; lo siguiente sigue **abierto** a propósito.

## Cerrado en este PR (CodeRabbit)

- Rollback de cooldown solo si sigue vigente el claim (`updateMany` con timestamp reclamado).
- Recordatorio / correo manual rechazan hold expirado (`BOOKING_EXPIRED`).
- Correo automático de enlace comparte el mismo claim de cooldown que el reenvío manual.
- Enlace de pago exige SMTP configurado (`requireTransporter`); sin transporte no consume cooldown.
- Plantilla de recordatorio: marcadores con `Object.hasOwn`.
- Log push: sin texto completo del mensaje; `playerId` reducido a sufijo.
- Listado `report:read` de clientes: teléfono enmascarado (`****1234`), contacto completo vía `GET .../with-player-contact`.

## Abierto — producto / infra

| Tema | Estado | Notas |
|------|--------|--------|
| **Push FCM/APNs real** | Abierto | Handoff actual: evento `booking_payment_reminder_push` en log para conector móvil. Falta worker/collector con acuse de entrega antes de tratar el canal como “push entregado”. |
| **Permiso explícito contacto** | Abierto | Teléfono completo solo en `with-player-contact` por reserva. Un permiso dedicado (p. ej. `contact:read`) para reportes ampliados queda para otra historia. |
| **WhatsApp enlace / recordatorio** | Abierto | Solo logs `booking_payment_link_whatsapp_deferred`; sin proveedor. |
| **Mutación staging del mailer** | Parcial | Otros correos transaccionales siguen en modo `email_preview` sin SMTP; solo el enlace de pago exige transporte. |

## Referencia

- ADR tarjeta: `docs/adr/ADR-006-card-payments-and-settlement.md`
- Evento push: `BookingNotificationsService.notifyPaymentReminder`