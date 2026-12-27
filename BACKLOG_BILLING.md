# Facturación y suscripciones

Trabajo local en feature/facturacion-planes, creada desde develop en ambos repositorios. Las revisiones anteriores reflejan su estado histórico. Las tareas se consideran validadas únicamente con evidencia de sus criterios de aceptación.

## Base y decisiones

- API en `3c7725e`, cliente en `1f1ea57`. Las ramas de origen de los cambios locales eran `fix/renovacion-planes`. No se publica ni despliega.
- Períodos mensuales, trimestrales y anuales en UTC. Importe entero en COP. Una obligación por suscripción e inicio de período. El precio de una obligación creada queda fijo.
- Gracia confirmada de siete días (168 horas), sin prórrogas, desde el fin del período pagado. El plazo no se reinicia con un rechazo. Si aún queda servicio por consumir, el pago conserva las fechas originales. Si también venció el ciclo adeudado, comienza al confirmar. La cancelación al fin de ciclo y la falta de pago son distintas.
- La suscripción puede seguir activa durante la gracia. La suspensión asigna Free sin eliminar datos y deja disponible el pago manual. La siguiente confirmación válida reactiva la suscripción.
- Un intento automático como máximo cada 24 horas. Una sesión de checkout no prueba el pago. Un resultado pendiente bloquea nuevos intentos. El pago manual por PSE usa la misma obligación.
- La documentación pública de [DaviPay](https://docs.davipay.com/v1/docs/tokenizacion-de-clientes) describe tokenización. Falta verificar la autorización bancaria sin cargo y el alcance habilitado para el comercio. No almacenar PAN ni CVV. No utilizar medios reales en pruebas.
- Se autorizaron campañas con límites y transferencias verificadas por el Maestro. Siguen sin aprobación los precios semestrales, saldos a favor, extensión manual de gracia y devoluciones automáticas. No emitir pagos, abonos ni notificaciones reales durante las pruebas.

## Auditoría

- Revisados Prisma y migraciones, servicios de `src/modules/subscriptions`, `card-payments/gateway`, guardas de establecimiento, portal `PlansPage` y contratos. La transacción tiene estado propio y las confirmaciones firman y verifican los datos con la pasarela. El plan efectivo se sincroniza en la transacción de activación.
- Riesgos prioritarios por verificar en la copia de trabajo de D: reanudación de una sesión en verificación bancaria, respuestas ambiguas, conciliación cuando falta el webhook y control de los reintentos.
- La integración actual solicita sesiones de checkout y valida confirmaciones. Los planes semestrales, la política de promoción y la devolución automática no tienen condiciones aprobadas.
- Sin migraciones nuevas durante la auditoría. El servidor de prueba debe ser desechable y estar separado del entorno real.

## Fase 0 · Resultados locales

- Línea base en D antes de trasladar archivos: 369 pruebas unitarias de API, cobros y configuración, 132 del cliente y 16 del flujo de suscripciones en PostgreSQL 18. Todos pasaron.
- Se trasladaron exclusivamente los 16 archivos de API y 6 del cliente de la rama de renovaciones tras verificar las versiones base. El resto de cambios de develop en cliente se conserva. Ahora pasan las 18 integraciones, incluyendo el límite histórico de tres días, ya sustituido, la competencia entre procesos y la reactivación por confirmación.
- Los archivos de implementación están en `src/modules/subscriptions`, `src/config/env.ts`, `scripts/subscriptions-daily.ts`, `test/e2e/subscriptions-flow.e2e-spec.ts` y, en cliente, en `src/api/subscriptions.ts`, `src/lib/plans.ts`, `src/pages/dashboard/PlansPage.tsx` y `src/components/plans/SubscriptionCheckoutDialog.tsx`, con pruebas asociadas.
- Casos pendientes: evidencia bancaria para el alta de propietario, cargos tokenizados sin interacción, reversión de operaciones con dinero, conciliación sin referencia del proveedor, controles de operador y requisitos legales. El estado IMPLEMENTADA indica que aún falta parte de la verificación integral.

## Seguridad, conciliación y ciclo
- subscriptions-payments.service.ts reserva el intento antes del checkout manual. Una colisión devuelve 409. Las confirmaciones pendientes con transacción bloquean nuevos pagos. El cliente reconoce paid y paid_unmatched.
- subscriptions-confirmations.service.ts reinicia el período solo si ya terminó al confirmar, conserva fechas originales en el evento. Decisión del propietario. Sin cambio de tarifa semestral hasta aprobación. Administradores solo consultan y registran incidencias.
- subscription-reconciliation.service.ts consulta con davipay.client.ts referencias conocidas antes de renovar, comprueba identidad, entorno e importe y reutiliza el bloqueo del webhook. Reporte estructurado con diferencias y sesiones de más de 24 h sin referencia. Falta contrato para localizar pagos sin referencia y expirar sesiones.
- 376 unitarias API antes de añadir conciliación. 20 integraciones con PostgreSQL y proveedor simulado después, control de arquitectura correcto. Sin migraciones en este tramo. La configuración original de reintentos se sustituyó en la revisión posterior. Aún son sesiones, no débitos.

## Avisos y administración
- billing-admin.controller.ts y billing-admin.service.ts con plan:manage. MasterPlansPage y BillingPanel consultan cartera, intentos y métricas. CSV de la página, incidencia categorizada sin texto sensible y actor de sesión. Sin endpoints de ajuste. Métricas de contratos activos en COP y cohortes por mes de vencimiento en Bogotá.
- billing-notices.service.ts usa MailTransport para propietarios activos con correo verificado. Avisos a 7 y 1 días, gracia, riesgo de suspensión y confirmación. Reserva única bajo bloqueo de suscripción. Ante fallo SMTP incierto se registra para revisión. SUBSCRIPTIONS_EMAIL_ENABLED=false por defecto. Pendiente probar entrega real, avisos de rechazos posteriores y comprobante fiscal.
- 22 pruebas PostgreSQL con limpieza por escenario (incluido envío simulado concurrente) y 138 pruebas de cliente en 8 suites. Sin migraciones. Pendiente validar permisos en entorno integrado y vigencia externa de sesiones.

## Transferencias y cupones
- El propietario confirmó como excepciones la verificación manual y las campañas por el Maestro. Mantener desactivado el débito hasta verificar el contrato. No hay tarifas semestrales aprobadas. La gestión general de descuentos sigue restringida al flujo de campañas.
- Migración 20261226093000_subscription_transfer_reports aplicada a PostgreSQL temporal. transfer-reports.controller y service, Transfers.tsx. El reporte pertenece a una obligación de la sede. Avisa en el panel y por correo a cuentas activas verificadas con el grupo y permiso globales. SUBSCRIPTIONS_TRANSFER_DESTINATION permite mostrar un destino verificado. Solo el Maestro verifica y decide. Un reporte pendiente no concede beneficios. Se conserva la gracia. Los pagos dobles se derivan a revisión sin abonar dos períodos.
- Migración 20261226100000_billing_campaigns en la misma base. billing-campaigns.controller y service, Campaigns.tsx, subscriptions-billing.service y billing-notices.service. Campañas por plan, cupos, vigencia al reservar, mínimo de pagos y antecedentes de suspensión. Una reserva por sede y campaña y una por ciclo. Una reserva consume un uso aunque se cambie de plan. Solo afecta una renovación futura del plan indicado. No hay cambios de tarifas globales.
- 25 integraciones, 378 unitarias API y arquitectura sin violaciones. Dos pruebas de interfaz de transferencias y 143 de planes y administración pasaron antes de campañas. Proveedor y correo simulados. Sin publicaciones ni cargos.

## Cambios de plan, indicadores y pruebas finales
- subscriptions-lifecycle.service.ts y PlansPage.tsx validan límites para descensos pagados al solicitarlos. Reservas del mes de Colombia salvo canceladas y expiradas. Se puede cancelar a Free en cualquier caso. Durante la gracia se omite la renovación pendiente y se conserva el historial. El pago posterior entra en conciliación. Se probó con cuatro espacios y no se borró ninguno.
- billing-admin.service.ts y BillingPanel.tsx incluyen cancelación de la cohorte inicial y conversión anual. El indicador anual usa duración de 360 días o más. Un enlace al portal autenticado requiere seleccionar la sede. Los enlaces individuales se incorporaron en la revisión posterior.
- ADR-009 y docs/operacion-facturacion.md contienen reglas, configuración, recuperación, respaldo y reversión. La conciliación rechaza datos incompletos después de consultar al proveedor. Nunca acreditar si falta el importe o la moneda.
- 26 integraciones de suscripciones contra PostgreSQL 18 aislado. Ambas migraciones aplicadas. 59 migraciones al día. Proveedor, banco y correo simulados. Las 1999 pruebas de 254 archivos del cliente pasaron. En la pasada completa de API pasaron 2006 pruebas, se omitieron 2 y fallaron 19. Se corrigió la expectativa de la prueba de descenso y pasaron las 57 de esa suite. Se ejecutaron las 18 pruebas del script cu-test-env en WSL con Node para Linux, TS transpilado, finales LF y Docker simulado. Pasaron las 18. Las dos pruebas adicionales de confirmaciones incompletas pasaron en la suite corregida. No se ha ejecutado toda la API por segunda vez en un entorno único.
- Sin cobros, correos reales, despliegues, commits ni push. Cambios de trabajo en develop. Revisar git status incluyendo archivos nuevos antes de preparar cualquier PR.

## Revisión de las 15 tareas en curso y las 14 bloqueadas

**Política vigente aprobada.** Siete días completos de gracia (168 horas desde el fin exclusivo del período), sin prórrogas. Si hay autorización, una apertura inicial de checkout y como máximo seis reintentos adicionales separados por 24 horas. Un resultado incierto o un reporte de transferencia pendiente impide reemplazar la sesión. La suspensión se aplica en la primera ejecución desde el límite. Débito de tarjeta desactivado. Un cambio local no modifica los valores de entornos desplegados. Revisar SUBSCRIPTIONS_MAX_RETRIES en cada entorno porque un valor explícito menor reduce el máximo. Las sedes ya suspendidas no se reactivan por el cambio de política.

### Revisión de las 15 tareas en curso

| Tareas | Resultado y evidencia |
| --- | --- |
| SEG-03, SEG-04, SEG-08 | El checkout manual y el programado revisan la existencia de otros intentos vivos, incluso si el último fue rechazado. Las reservas técnicas conservan su referencia. Falta verificar cierre, caducidad y recuperación desde el comercio de una sesión cuyo resultado nunca se recibió. No dar por fallido un pago por tiempo transcurrido. |
| SEG-10 | Duplicados en conciliación sin segunda activación. Se registra incidencia de devolución. El movimiento financiero de devolución continúa fuera del alcance aprobado. |
| CON-03 | Con referencia conocida se consulta automáticamente. Si nunca hubo webhook, el Maestro puede aportar la referencia en el historial. La API obtiene el resultado del proveedor y verifica factura, referencia, identificador, entorno, moneda e importe. Un dato discordante o respuesta pendiente no activa el plan. Falta búsqueda automática por factura cuando no hay referencia. |
| FAC-04, FAC-05, FAC-08, FAC-10 | Los errores de solicitud definitivos detienen el reintento automático. Los temporales respetan la ventana de 24 horas. Se revisan estados locales y se concilian referencias conocidas. Los eventos de apertura y fallo incluyen plazo, intervalo y máximo. La política se configura mediante entorno y constantes versionadas. Se probaron seis reintentos con procesos concurrentes, límite cero y gracia al milisegundo. |
| NOT-07 | Un comprobante por cargo pagado y propietario verificado. Ventana de detección de 24 horas. Se probaron dos pagos simultáneos y dos procesos con correo simulado. Falta comprobar SMTP en el entorno de destino. No es factura electrónica. |
| ADM-05 | Enlace autenticado con periodId en el panel. No contiene sesión, tarjeta ni credenciales. El servidor vuelve a comprobar la sede y el período al pedir checkout. El enlace viejo se rechaza. |
| COM-05, COM-08 | El Maestro puede restringir el cupón por duración, incluyendo trimestre o año anticipado. Publicación opcional para recuperación en el portal. Los códigos privados quedan ocultos y las sedes suspendidas solo pueden reservar tras reactivar. La deuda actual no cambia. No se envía publicidad automática. |
| DEB-11, QA-13 | Pruebas de permisos, rechazo de referencias incorrectas, aislamiento de sede, concurrencia y registros sin datos de tarjetas. Pendientes revisión de cumplimiento del comercio, Cerbos integrado, autenticación del proveedor y comprobación de entrega real antes de producción. |

### Revisión de las 14 bloqueadas

- **KPI-08 resuelta localmente.** El Maestro registra o corrige una comisión del extracto en pagos COP confirmados. Solo se modifica la comisión. La bitácora conserva usuario, valor anterior y nuevo. Actualizaciones concurrentes desfasadas se rechazan. Bruto, comisiones y neto se calculan sobre los mismos pagos con comisión conocida. Se informa aparte cuántos carecen de ella.
- **DEB-02 evaluada.** [Wompi Colombia](https://docs.wompi.co/docs/colombia/fuentes-de-pago-3ds/) documenta fuentes de pago con 3RI sujetas a activación y [tokens de aceptación](https://docs.wompi.co/docs/colombia/metodos-de-pago/). Es una alternativa a evaluar comercialmente si DaviPay no habilita el servicio. Implicaría un adaptador y nuevas pruebas de consentimiento y conciliación. No se incorporó otro proveedor.
- **DEB-01, DEB-04 a DEB-08.** DaviPay documenta [tokenización](https://docs.davipay.com/docs/tokenizacion-de-clientes) y [cobros con token](https://docs.davipay.com/docs/cobrar-con-token). Falta verificar el contrato específico de la cuenta y la autorización para activar el débito. No se capturan tarjetas ni se simula un cobro de cero.
- **FAC-11.** La [guía de checkout](https://docs.davipay.com/docs/checkout-implementacion) no proporciona aquí evidencia suficiente para cancelar remotamente sesiones desconocidas. Esperar confirmación del proveedor.
- **ADM-06.** No implementar por decisión expresa de mantener siete días sin prórrogas.
- **NOT-09, COM-03, PLA-04, QA-15.** Faltan canal y consentimiento para WhatsApp, precios semestrales aprobados, reglas para saldos a favor y revisión tributaria, legal y de privacidad, respectivamente.

### Verificación de esta revisión

- API en develop. Módulos de suscripciones, configuración, Prisma y test/e2e/subscriptions-flow.e2e-spec.ts. Cliente en develop. Contrato de suscripción, PlansPage, BillingPanel y Campaigns. Sin commit, push ni despliegue.
- PostgreSQL temporal con 61 migraciones aplicadas. Nuevas 20261226113000_subscription_statement_fee y 20261226120000_campaign_eligibility. Columnas opcionales y publicación desactivada por defecto. Conservar los datos financieros en una reversión.
- Pasaron 394 pruebas unitarias de la API, 98 del cliente, 28 integraciones de suscripciones, y control de arquitectura. Pruebas dirigidas a los módulos afectados. Banco, pasarela y correo simulados.

## Estado actual en feature/facturacion-planes

39 validadas, 68 implementadas, 5 en progreso y 12 bloqueadas. El débito sigue apagado. Los seis reintentos separados al menos 24 horas solo preparan sesiones de pago manual.

- SEG-03 y SEG-04. El cliente valida el intento después de cargar el script y antes de abrir el pago. Bloquea aperturas simultáneas por suscripción donde hay Web Locks. La API comprueba sede, permisos, importes, vigencia y estado. Falta invalidación remota y comprobar dos dispositivos con DaviPay (FAC-11).
- SEG-08. Se repite una vez la escritura condicional ante errores transitorios. Fallos simulados antes y después del commit conservaron una sesión y un evento con una llamada al proveedor. Falta recuperar una sesión tras perder el proceso completo mediante consulta por referencia.
- SEG-10 implementada en el alcance aprobado. El Maestro puede reportar por intento un duplicado y una solicitud de devolución. Se conserva actor y fecha, sin ejecutar devoluciones ni tocar saldos. Dos envíos concurrentes de la misma categoría devolvieron el mismo registro.
- DEB-11 y QA-13. Se restringe el script de planes en producción y se probaron permisos, sesión invalidada, URL ajena, intentos simultáneos y recuperación. Pendientes pruebas de comercio, revisión de configuración del entorno y validación de cumplimiento.
- Evidencia local de la API 3141aa3 y del cliente 15a80ac. Pasaron 396 pruebas unitarias de la API, 34 integraciones con PostgreSQL y 146 pruebas del cliente. TypeScript pasó en ambos repositorios, además de arquitectura y ESLint en la API. Sin cobros reales.

### Correcciones de la revisión de facturación

- Se separaron la creación y la validación de la restricción de comisiones en dos migraciones. Se comprobó la instalación en una base vacía. No se midió la duración sobre una tabla de producción.
- Antes de reservar un intento se bloquea el período y se comprueba si hay una transferencia pendiente. El portal separa el reporte de transferencia de la apertura del checkout. Una sesión ya abierta en otro equipo sigue dependiendo del proveedor.
- Al crear el período se comprueba el ciclo vigente bajo bloqueo y se busca el descuento por suscripción y vencimiento. Un lote atrasado no debe recrear la deuda de un pago tardío.
- El fallo técnico sin sesión ni transacción se recupera sobre la misma reserva. Un rechazo confirmado con identificador de transacción requiere una referencia nueva.
- Se probó el rechazo HTTP de acceso sin membresía. El panel utiliza la zona horaria de la sede para el vencimiento. La verificación del Maestro y la aplicación del cupón vuelven a consultar los datos del servidor.
- Continúan pendientes la comprobación en el entorno del comercio y la validación entre dispositivos. El débito automático sigue desactivado.

### Correcciones de la revisión del PR #89

- `LiveCheckoutGateway` delega `lookupTransaction`: la conciliación del Maestro y la programada consultan al proveedor a través del mismo adaptador que abre las sesiones, no solo del cliente instanciado directo.
- Las cohortes del panel usan el fin exclusivo del período (`p.starts_at<=start_at AND p.ends_at>start_at AND p.paid_at<=start_at`), alineadas con `docs/operacion-facturacion.md`.
- La validación previa al checkout (`POST .../attempts/:chargeId/validate`) selecciona `recontractClaimedAt` y rechaza el período del contrato anterior durante una recontratación en vuelo, con la misma frontera temporal que `assertPeriodOfCurrentContract`.
- La gracia de la renovación diaria se mide con el reloj real e inyectable del intento, no con la hora congelada del lote; la revalidación previa al checkout también rechaza abrir una sesión pasadas las 168 horas.
- La sesión manual revalida el período bajo bloqueo antes de publicarse: un período cerrado responde `PERIOD_ALREADY_PAID` y un reporte de transferencia pendiente responde `SUBSCRIPTION_PAYMENT_IN_PROGRESS`, sin derivar el rechazo a `settledAttempt`. El cobro diario aplica la misma revalidación antes de guardar su sesión y la cuenta como omitida si el período se cerró durante el checkout.
- La aprobación de una transferencia sobre un período cerrado registra el ingreso verificado como cargo `paid_unmatched` con evento `payment_requires_reconciliation`, sin reactivar la suscripción ni conceder otro período; un período pagable conserva la aplicación normal.
- Se añadieron pruebas unitarias para los servicios y controladores de facturación que solo tenían cobertura e2e (avisos, campañas, cartera, transferencias, conciliación y validación de checkout); la cobertura local de código nuevo quedó sobre el 80 % de líneas y el 70 % de ramas de la política.

### Requisitos para las 12 bloqueadas

- FAC-11 requiere documentación y entorno de prueba para consultar, vencer y revocar sesiones por referencia.
- DEB-01 y DEB-04 a DEB-08 requieren confirmación del contrato para validar sin cobro, tokenizar, actualizar y revocar medios, recurrencia, códigos de rechazo y pruebas. Habilitar débitos requiere una autorización posterior expresa.
- NOT-09 requiere proveedor, plantillas y consentimiento de WhatsApp aprobados.
- ADM-06 queda excluida por decisión de negocio. Siete días fijos sin prórrogas.
- COM-03 requiere dos precios semestrales en COP para Básico y Premium. Sigue oculto.
- PLA-04 requiere reglas de emisión, aplicación, vencimiento y reversión de créditos.
- QA-15 requiere revisión contable y jurídica de facturación, impuestos, datos, consentimientos y devoluciones.

## Inventario de las 124 tareas

### Fase 0 — Auditoría del sistema actual

- **VALIDADA** · AUD-01 · Revisar arquitectura, servicios y modelos existentes.
- **VALIDADA** · AUD-02 · Identificar estados actuales de suscripciones y pagos.
- **VALIDADA** · AUD-03 · Revisar y ejecutar las 18 pruebas de integración con PostgreSQL.
- **VALIDADA** · AUD-04 · Verificar duración y comportamiento del período de gracia.
- **IMPLEMENTADA** · AUD-05 · Revisar integración y capacidades de la API de DaviPay.
- **VALIDADA** · AUD-06 · Identificar funcionalidades existentes y deuda técnica.

### Fase 1 — Seguridad y consistencia financiera

- **VALIDADA** · SEG-01 · Garantizar una única obligación de pago por ciclo de facturación.
- **VALIDADA** · SEG-02 · Implementar o verificar idempotencia de pagos.
- **EN PROGRESO** · SEG-03 · Prevenir cobros duplicados entre sesiones diferentes.
- **EN PROGRESO** · SEG-04 · Controlar sesiones anteriores de DaviPay.
- **VALIDADA** · SEG-05 · Validar autenticidad y contenido de webhooks.
- **VALIDADA** · SEG-06 · Controlar webhooks duplicados y fuera de orden.
- **VALIDADA** · SEG-07 · Verificar protección contra concurrencia.
- **EN PROGRESO** · SEG-08 · Implementar recuperación ante fallos entre DaviPay y PostgreSQL.
- **VALIDADA** · SEG-09 · Validar montos, moneda y referencias de pago.
- **IMPLEMENTADA** · SEG-10 · Implementar gestión de devoluciones y pagos duplicados.
- **IMPLEMENTADA** · SEG-11 · Implementar auditoría de operaciones financieras.
- **IMPLEMENTADA** · SEG-12 · Proteger credenciales y datos sensibles.

### Fase 2 — Conciliación de pagos

- **VALIDADA** · CON-01 · Consultar estados de transacciones en DaviPay.
- **IMPLEMENTADA** · CON-02 · Implementar conciliación automática programada.
- **IMPLEMENTADA** · CON-03 · Detectar pagos confirmados sin webhook.
- **VALIDADA** · CON-04 · Detectar diferencias entre proveedor y base de datos.
- **IMPLEMENTADA** · CON-05 · Implementar recuperación de transacciones inconsistentes.
- **IMPLEMENTADA** · CON-06 · Generar alertas y reportes de conciliación.

### Fase 3 — Ciclo de vida de suscripciones

- **IMPLEMENTADA** · SUS-01 · Separar estados de suscripción y transacción.
- **IMPLEMENTADA** · SUS-02 · Formalizar transiciones de estados permitidas.
- **VALIDADA** · SUS-03 · Configurar período de gracia.
- **VALIDADA** · SUS-04 · Implementar suspensión automática.
- **IMPLEMENTADA** · SUS-05 · Restringir funcionalidades de planes suspendidos desde backend.
- **IMPLEMENTADA** · SUS-06 · Mantener acceso a la sección de pagos.
- **VALIDADA** · SUS-07 · Implementar reactivación automática.
- **VALIDADA** · SUS-08 · Conservar datos de clientes suspendidos.
- **VALIDADA** · SUS-09 · Implementar cancelación de suscripciones.
- **VALIDADA** · SUS-10 · Definir fechas de renovación después de pagos tardíos.

### Fase 4 — Motor de facturación y reintentos

- **IMPLEMENTADA** · FAC-01 · Separar facturación de la integración con DaviPay.
- **IMPLEMENTADA** · FAC-02 · Definir una interfaz común de proveedores de pago.
- **IMPLEMENTADA** · FAC-03 · Centralizar generación de obligaciones de pago.
- **VALIDADA** · FAC-04 · Clasificar errores temporales y definitivos.
- **VALIDADA** · FAC-05 · Implementar reintentos inteligentes.
- **VALIDADA** · FAC-06 · Garantizar máximo un intento automático cada 24 horas.
- **VALIDADA** · FAC-07 · Detener reintentos al confirmar un pago.
- **VALIDADA** · FAC-08 · Consultar pagos pendientes antes de crear nuevas sesiones.
- **VALIDADA** · FAC-09 · Configurar cantidad máxima de reintentos.
- **IMPLEMENTADA** · FAC-10 · Implementar políticas de cobro configurables y auditables.
- **BLOQUEADA** · FAC-11 · Gestionar expiración de sesiones de pago.

### Fase 5 — Notificaciones automáticas

- **IMPLEMENTADA** · NOT-01 · Implementar servicio de notificaciones.
- **IMPLEMENTADA** · NOT-02 · Notificar próximas renovaciones.
- **IMPLEMENTADA** · NOT-03 · Enviar recordatorios antes del vencimiento.
- **IMPLEMENTADA** · NOT-04 · Notificar pagos rechazados.
- **IMPLEMENTADA** · NOT-05 · Notificar inicio y finalización del período de gracia.
- **IMPLEMENTADA** · NOT-06 · Notificar suspensión y reactivación.
- **IMPLEMENTADA** · NOT-07 · Enviar confirmaciones y comprobantes de pago.
- **IMPLEMENTADA** · NOT-08 · Integrar correo electrónico.
- **BLOQUEADA** · NOT-09 · Integrar WhatsApp con consentimiento del cliente.
- **IMPLEMENTADA** · NOT-10 · Evitar notificaciones duplicadas o excesivas.
- **IMPLEMENTADA** · NOT-11 · Gestionar plantillas e historial de entregas.

### Fase 6 — Dashboard administrativo

- **IMPLEMENTADA** · ADM-01 · Crear panel de gestión de suscripciones.
- **IMPLEMENTADA** · ADM-02 · Visualizar clientes activos, en gracia y suspendidos.
- **IMPLEMENTADA** · ADM-03 · Consultar historial de pagos e intentos.
- **IMPLEMENTADA** · ADM-04 · Visualizar cartera pendiente.
- **VALIDADA** · ADM-05 · Generar enlaces de pago manualmente.
- **BLOQUEADA** · ADM-06 · Permitir extensión administrativa de la gracia.
- **VALIDADA** · ADM-07 · Registrar pagos externos con verificación.
- **IMPLEMENTADA** · ADM-08 · Gestionar descuentos administrativos.
- **IMPLEMENTADA** · ADM-09 · Gestionar permisos y roles administrativos.
- **IMPLEMENTADA** · ADM-10 · Auditar cambios administrativos.
- **IMPLEMENTADA** · ADM-11 · Exportar reportes financieros.
- **IMPLEMENTADA** · ADM-12 · Visualizar indicadores de renovación y recuperación.

### Fase 7 — Débito automático y métodos de pago

- **BLOQUEADA** · DEB-01 · Verificar soporte de tokenización y recurrencia en DaviPay.
- **IMPLEMENTADA** · DEB-02 · Evaluar proveedor alternativo si DaviPay no lo soporta.
- **IMPLEMENTADA** · DEB-03 · Implementar autorización explícita de cobros recurrentes.
- **BLOQUEADA** · DEB-04 · Registrar referencias tokenizadas de métodos de pago.
- **BLOQUEADA** · DEB-05 · Permitir actualizar y eliminar métodos de pago.
- **BLOQUEADA** · DEB-06 · Implementar cobros automáticos recurrentes.
- **BLOQUEADA** · DEB-07 · Clasificar rechazos de tarjetas.
- **BLOQUEADA** · DEB-08 · Integrar débito automático con el motor de reintentos.
- **IMPLEMENTADA** · DEB-09 · Permitir desactivar el débito automático.
- **IMPLEMENTADA** · DEB-10 · Implementar pago manual como alternativa.
- **EN PROGRESO** · DEB-11 · Verificar requisitos de seguridad y cumplimiento.

### Fase 8 — Planes y estrategias comerciales

- **IMPLEMENTADA** · COM-01 · Soportar planes mensuales.
- **IMPLEMENTADA** · COM-02 · Soportar planes trimestrales.
- **BLOQUEADA** · COM-03 · Soportar planes semestrales.
- **IMPLEMENTADA** · COM-04 · Soportar planes anuales.
- **IMPLEMENTADA** · COM-05 · Configurar descuentos por pago anticipado.
- **VALIDADA** · COM-06 · Implementar cupones promocionales.
- **IMPLEMENTADA** · COM-07 · Implementar descuentos por fidelidad.
- **IMPLEMENTADA** · COM-08 · Implementar campañas de recuperación de clientes.
- **VALIDADA** · COM-09 · Controlar vigencia y límites de promociones.
- **IMPLEMENTADA** · COM-10 · Conservar historial de precios contratados.
- **IMPLEMENTADA** · COM-11 · Implementar métodos de pago alternativos.
- **IMPLEMENTADA** · COM-12 · Notificar cambios de precios.

### Fase 9 — Cambios de planes y prorrateo

- **IMPLEMENTADA** · PLA-01 · Implementar upgrade de planes.
- **IMPLEMENTADA** · PLA-02 · Implementar downgrade de planes.
- **IMPLEMENTADA** · PLA-03 · Definir reglas de prorrateo.
- **BLOQUEADA** · PLA-04 · Gestionar saldos a favor.
- **IMPLEMENTADA** · PLA-05 · Programar cambios para el siguiente ciclo.
- **VALIDADA** · PLA-06 · Validar límites del nuevo plan.
- **IMPLEMENTADA** · PLA-07 · Mostrar valor y condiciones antes de confirmar cambios.
- **IMPLEMENTADA** · PLA-08 · Auditar historial de cambios de plan.

### Fase 10 — Indicadores de negocio

- **IMPLEMENTADA** · KPI-01 · Calcular ingresos recurrentes mensuales (MRR).
- **IMPLEMENTADA** · KPI-02 · Calcular ingresos recurrentes anuales (ARR).
- **IMPLEMENTADA** · KPI-03 · Calcular tasa de renovación.
- **IMPLEMENTADA** · KPI-04 · Calcular tasa de cancelación (Churn).
- **IMPLEMENTADA** · KPI-05 · Calcular tasa de recuperación de pagos.
- **IMPLEMENTADA** · KPI-06 · Calcular ingreso promedio por cliente (ARPU).
- **IMPLEMENTADA** · KPI-07 · Medir efectividad de reintentos.
- **VALIDADA** · KPI-08 · Medir ingresos netos y comisiones.
- **IMPLEMENTADA** · KPI-09 · Medir conversión a planes anuales.
- **IMPLEMENTADA** · KPI-10 · Visualizar evolución histórica de indicadores.

### Fase 11 — Calidad, estabilidad y producción

- **VALIDADA** · QA-01 · Ampliar pruebas unitarias.
- **VALIDADA** · QA-02 · Ampliar pruebas de integración con PostgreSQL.
- **VALIDADA** · QA-03 · Implementar pruebas de concurrencia.
- **VALIDADA** · QA-04 · Implementar pruebas de idempotencia.
- **VALIDADA** · QA-05 · Simular caídas del proveedor de pagos.
- **VALIDADA** · QA-06 · Probar vencimientos, zonas horarias y límites de fechas.
- **VALIDADA** · QA-07 · Probar suspensión y reactivación.
- **VALIDADA** · QA-08 · Implementar pruebas end-to-end.
- **IMPLEMENTADA** · QA-09 · Implementar observabilidad y logs estructurados.
- **IMPLEMENTADA** · QA-10 · Implementar alertas de errores críticos.
- **IMPLEMENTADA** · QA-11 · Definir recuperación y respaldo de datos.
- **IMPLEMENTADA** · QA-12 · Preparar migraciones y estrategia de rollback.
- **EN PROGRESO** · QA-13 · Validar seguridad antes de producción.
- **IMPLEMENTADA** · QA-14 · Documentar arquitectura y reglas de negocio.
- **BLOQUEADA** · QA-15 · Validar requisitos legales, tributarios y protección de datos.
