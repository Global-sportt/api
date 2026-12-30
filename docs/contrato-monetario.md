# Contrato monetario de la plataforma

COP usa pesos enteros en todos los campos monetarios con sufijo Minor.
45000 representa $45.000 COP tanto al crear una cancha como al reservar,
abonar, registrar caja, exportar o enviar un cobro a la pasarela.
No se multiplica ni se divide COP por 100.

Para otras monedas, currencyExponent determina su escala usando la tabla explícita ISO 4217 de SIX
compartida por API, cliente y móvil. USD usa 2, JPY usa 0 y KWD usa 3. Los valores almacenados
son enteros. Los BigInt se serializan como texto decimal.

El nombre Minor se conserva por compatibilidad. COP es una decisión de la
plataforma sobre su unidad cobrable, explícita en currencyExponent.
No se modifica la fórmula de las comisiones ni la conciliación de pagos COP.

## Datos anteriores de pruebas

El cliente anterior multiplicaba algunos importes COP por 100 en canchas,
abonos y caja. Otros flujos, como planes y eventos, ya usaban pesos enteros.
El importe por sí solo no permite distinguir esas procedencias.

No ejecutar una migración global de división por 100. Antes de usar registros
antiguos en una prueba de cobro, volver a configurar la tarifa de la cancha con
el formulario corregido y crear una reserva nueva. Reservas, créditos, cierres,
movimientos y pagos históricos deben mantenerse como evidencia o sustituirse
por un conjunto nuevo de pruebas, sin reutilizar sus saldos.

La corrección cambia código y documentación, sin modificar bases desplegadas.
