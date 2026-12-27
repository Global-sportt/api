# Operación de facturación de sedes

## Alcance y configuración

La unidad de cobro es una sede y un período. Los importes COP se conservan como enteros según el catálogo existente. Antes de habilitar el servicio, aplicar las migraciones, regenerar Prisma y comprobar el contrato de la pasarela y las cuentas del Maestro. La API usa el checkout de DaviPay. Cada sesión requiere que el propietario confirme el pago. No hay débito desatendido ni validación bancaria por cero. El registro no solicita PAN ni CVV. PSE depende de los medios habilitados por el comercio.

| Variable | Comportamiento |
| --- | --- |
| SUBSCRIPTIONS_SCHEDULER_ENABLED | En producción se ejecuta por defecto al iniciar y cada hora. En pruebas no arranca. Desactivar si se usa otro proceso. |
| SUBSCRIPTIONS_MAX_RETRIES | De 0 a 6 reintentos adicionales. Predeterminado 6. Separación automática mínima de 24 horas. |
| SUBSCRIPTIONS_EMAIL_ENABLED | Activa recordatorios del ciclo para propietarios activos con correo verificado y SMTP. Por defecto apagado. |
| SUBSCRIPTIONS_TRANSFER_DESTINATION | Texto público de recaudo. En blanco se oculta el destino. Nunca incluir datos de acceso. |
| WEB_APP_URL | Origen del portal para enlaces autenticados. El propietario debe seleccionar la sede correcta. |

Con SMTP configurado, reportar una transferencia genera un aviso independiente al Maestro verificado. El panel consulta reportes cada minuto. Sin SMTP, el reporte sigue en el panel y se registra una alerta. No hay reenvío automático de un mensaje con entrega incierta. El comando `npm run subscriptions:daily -- --dry-run` evalúa el lote sin abrir sesiones. La ejecución manual procesa vencimientos. La conciliación y los avisos pertenecen al programador interno.

## Ciclo y confirmaciones

- Alta pendiente de pago en Free. Una renovación impaga conserva el plan activo durante 168 horas desde el fin exclusivo del ciclo. La suspensión se materializa en la primera ejecución posterior al límite. Una caída del proceso puede retrasarla.
- Se reutiliza la sesión pendiente. Una referencia en verificación impide iniciar otro pago. Un fallo técnico sin sesión conserva la referencia recuperable. Se reserva el intento antes de contactar al proveedor. Los plazos usan instantes UTC. La interfaz y los meses de indicadores usan Colombia.
- Los resultados de la pasarela se verifican antes de actualizar el período. Solo se concilian automáticamente transacciones con identificadores conocidos. Si falta una referencia al cabo de 24 horas, revisar en el comercio. No inferir un rechazo por silencio. No emitir otra orden con un resultado incierto.
- Un pago durante el ciclo impago conserva las fechas originales. Si ese ciclo ya terminó se calcula uno completo desde la confirmación, y la bitácora conserva las fechas originales. Una aprobación por un período ya pagado o cerrado se dirige a conciliación. Revisar el dinero duplicado con el banco. No se generan devoluciones automáticas.
- La cancelación antes de vencer es programada. Durante la gracia pasa a Free y cierra el período impago. Los datos se conservan. El descenso de pago requiere que los espacios activos y las reservas del mes colombiano, excluidas canceladas y expiradas, estén dentro de los límites al solicitarlo. Free permanece disponible.
- Un reporte por llave o transferencia pertenece a una sede y un período. Se introduce únicamente la referencia de operación. El reporte en sí no salda ni extiende la gracia. Verificar en el banco el ingreso, beneficiario, moneda, valor y referencia antes de aprobar. El Maestro necesita grupo global y permiso de plataforma plan:manage. Si el pago ya se aplicó por PSE, revisar un posible duplicado. La API impide aplicarlo dos veces. Una referencia aprobada es única.
- El Maestro define plan, porcentaje entero entre 1 y 99, cupos, vigencia, mínimo de períodos pagados y elegibilidad por suspensión anterior. El código se reserva dentro de la vigencia, una vez por sede y campaña y una vez por ciclo, antes de crear la obligación. Se redondea el descuento hacia abajo en COP. Aplica al plan indicado en la próxima renovación. No altera deudas existentes ni se acumula. El cupo queda reservado aunque luego cambie el plan.

## Lectura del panel

MRR y ARR representan el valor recurrente de contratos activos en COP, incluida la gracia. ARPU usa sedes de pago como denominador. Los descuentos de una renovación afectan el recaudo del período. Cartera suma períodos pendientes y fallidos vencidos. La historia agrupa por mes de vencimiento, con renovación sobre períodos consecutivos, recuperación sobre períodos con un rechazo o fallo persistido y éxito sobre períodos con otro intento numerado. Los reintentos técnicos que reutilizan la fila no se cuentan como otro intento. Cancelación usa eventos de terminación entre las sedes con período pagado al inicio del mes. Conversión anual cuenta el paso de períodos cortos a ciclos pagados de al menos 360 días. Los datos anteriores al historial disponible pueden faltar. El Maestro registra la comisión del extracto por pago confirmado en COP. Los totales de liquidación solo incluyen pagos con comisión conocida y separan el número de pagos excluidos. Una corrección exige el valor anterior y queda auditada.

## Respaldo, reversión y alertas

1. Antes de migrar, respaldar la base completa de forma cifrada y validar restauración en una instancia aislada. Guardar también el punto de recuperación de PostgreSQL y el inventario de transacciones del comercio. Seguir el procedimiento de acceso del operador.
2. Las migraciones 20261226093000 y 20261226100000 agregan tablas e índices. Las migraciones 20261226113000 y 20261226120000 agregan la comisión del extracto y la elegibilidad de campañas. Conservar los cuatro cambios al revertir el código. Los índices parciales protegen la unicidad de reportes pendientes y referencias aprobadas. Conservarlos si se regenera SQL desde Prisma.
3. Si se requiere retroceder, detener el proceso interno y el cron, bloquear temporalmente las escrituras de facturación y conservar los webhooks para conciliación. Evitar que una versión anterior facture sin leer transferencias o cupones reservados. Mantener las tablas y la bitácora. No eliminar datos financieros al revertir una aplicación.
4. Para recuperación, restaurar en una instancia aislada, comparar períodos, pagos, intentos, cupones, reportes y eventos posteriores al respaldo contra los movimientos verificados. Resolver diferencias antes de reanudar. Hacer una simulación y verificar con dos ejecuciones solapadas que cada intento sea único. No se ha realizado un simulacro de restauración de producción.
5. Vigilar subscriptions_daily, subscription_reconciliation_alert, subscription_unverified_sessions, billing_email_uncertain, transfer_alert_unavailable y transfer_alert_uncertain. Revisar los registros de conciliación y el panel ante fallos. No copiar credenciales, firmas o datos de tarjetas a los registros.

## Reglas confirmadas en la revisión

- La gracia es de siete días (168 horas) sin prórroga. El intento inicial y hasta seis reintentos son aperturas de sesión. No existe débito automático. Un valor explícito de SUBSCRIPTIONS_MAX_RETRIES inferior a seis mantiene ese límite menor. No reactivar automáticamente las sedes ya suspendidas.
- En el historial del Maestro se puede consultar un pago que no recibió webhook con la referencia de DaviPay. No introducir números de tarjeta ni credenciales. Solo se reconoce una aprobación verificada contra el proveedor. No reintentar pagos con resultado incierto.
- El enlace del panel identifica la obligación y requiere iniciar sesión con la sede correcta. Al cerrar el período deja de servir. Los recibos se generan por pago confirmado durante las últimas 24 horas y se envían cuando el correo de facturación está habilitado. Ante interrupciones más largas revisar el historial.
- Los cupones por duración se aplican al precio de catálogo para esa periodicidad. Las ofertas de recuperación solo se muestran si el Maestro habilita su publicación. La sede debe reactivarse antes de reservar el descuento. No se reduce la obligación vencida.

## Verificaciones antes de publicar planes

1. Publicar primero la API con POST /establishments/:establishmentId/subscription/attempts/:chargeId/validate. Un rechazo o error debe impedir la apertura. Probar un intento pagado y una sede ajena.
2. Verificar que DAVIPAY_CHECKOUT_SCRIPT_URL y VITE_DAVIPAY_CHECKOUT_SCRIPT_URL coincidan exactamente con la URL HTTPS aprobada. Ambas usan por defecto https://checkout.epayco.co/checkout-v2.js. Reconstruir el cliente al cambiarla. No incluir secretos.
3. Probar dos pestañas y dos equipos en el entorno de pruebas del comercio. Web Locks solo coordina navegadores compatibles dentro del mismo origen y perfil. La validación local no cancela sesiones ya abiertas. Si se pierde la respuesta consultar al proveedor antes de repetir la operación.
4. En el historial del Maestro, abrir Revisar pago para registrar un posible duplicado o una petición de devolución. Cada categoría se registra una sola vez por intento. El registro no acredita una devolución bancaria ni modifica el saldo.
5. Mantener el débito automático desactivado. No solicitar datos de tarjetas. La publicación no implica autorización para activar recurrencia.
