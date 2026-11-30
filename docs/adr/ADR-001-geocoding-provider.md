# ADR-001 — Proveedor de geocodificación

- **Estado:** Propuesto (pasa a Aceptado al integrarse el PR)
- **Fecha:** 2026-11-29
- **Decisores:** Daniel Rangel
- **Alcance:** API de Reservas; alta y edición de establecimientos
- **Referencia:** CU-17tj301jpe7

## Contexto

El modelo `Establishment` guarda hoy una única cadena `address: String?` y no tiene
ciudad ni coordenadas. Para recomendar espacios por cercanía necesitamos, por cada
establecimiento:

- `city`: ciudad normalizada, para filtros y agrupaciones.
- `latitude` / `longitude`: punto del establecimiento, para ordenar por distancia y
  pintarlo en el mapa.

La geocodificación ocurre **una vez por establecimiento** (al registrarse o cuando
cambia su dirección), no en cada búsqueda. El volumen es bajo: decenas o cientos de
altas al mes, no millones de peticiones. Por eso el coste por petición no es el
criterio principal; sí lo son la **posibilidad de almacenar el resultado de forma
permanente**, la cobertura en Colombia y el cumplimiento de los términos del
proveedor.

### Requisitos

| ID | Requisito |
|---|---|
| R1 | Guardar ciudad y coordenadas mientras el establecimiento esté activo, sin fecha de caducidad. |
| R2 | Mostrar el punto en un mapa (Mapbox GL JS, MapLibre o Leaflet) y usarlo para cercanía. |
| R3 | No bloquear el alta del establecimiento si el proveedor falla. |
| R4 | La clave vive solo en el servidor; nunca en el repositorio ni en el cliente. |
| R5 | Cobertura razonable de direcciones colombianas, incluida la nomenclatura (`Calle 123 #45-67`, `Km`, `Vía`). |
| R6 | Cumplir los términos del proveedor y la normativa colombiana de datos personales. |

## Alternativas consideradas

### Opción A — Google Geocoding API

**Coste.** SKU *Geocoding* (Essentials): 10.000 eventos gratuitos al mes y
**USD 5,00 por 1.000** peticiones a partir de ahí (lista global de precios, consultada
el 2026-11-29).

**Cobertura.** Es la mejor opción para Colombia a nivel de dirección: resuelve
nomenclatura urbana, intersecciones y direcciones con complementos. En zonas rurales
o direcciones informales suele superar a las alternativas basadas en OpenStreetMap.

**Límites.** 3.000 consultas por minuto por proyecto; requiere cuenta de facturación
y una API key restringida.

**Términos de almacenamiento.** Los *Maps Service Specific Terms* de Google impiden
usar este resultado como base de un catálogo permanente:

- §6.2: el contenido de la Geocoding API **no puede usarse junto con un mapa que no
  sea de Google**. Si el frontend usa Mapbox GL JS, MapLibre o Leaflet/OSM, el uso de
  coordenadas obtenidas con Google queda fuera de los términos.
- §6.3.1: solo permite caché temporal de latitud/longitud durante **30 días
  consecutivos**, tras los cuales hay que borrarla.
- §6.3.2: permite caché indefinida únicamente para la funcionalidad directa del
  *End User* que originó la petición, con los datos **aislados a ese End User y sin
  usarse entre varios End Users**. Un directorio público de establecimientos muestra
  la ubicación de un establecimiento a muchos jugadores: exactamente el uso que la
  cláusula prohíbe.

**Veredicto.** Mejor cobertura, pero su modelo de licencia no encaja con guardar
coordenadas de establecimientos de forma indefinida y mostrarlas a todos los usuarios.

### Opción B — Mapbox Geocoding API v6

**Coste.** *Temporary geocoding*: 100.000 peticiones gratis al mes. *Permanent
geocoding* (`permanent=true`): **USD 5,00 por 1.000** peticiones, sin tramo gratuito,
de 1 a 500.000 al mes. Exige tarjeta de crédito o contrato enterprise.

**Cobertura.** Cobertura global; el español está en la categoría *global coverage*.
En Colombia funciona bien en corredores urbanos (Bogotá, Medellín, Cali,
Barranquilla), pero es más débil que Google en direcciones rurales, informales o de
conjuntos cerrados. Es un riesgo asumible si se valida y se permite corregir el pin.

**Límites.** 1.000 peticiones por minuto por cuenta, ajustable. Muy por encima de
nuestro volumen.

**Términos de almacenamiento.** La documentación de Mapbox distingue dos modos:
los resultados *temporary* no se pueden cachear; los *permanent* **sí se pueden
cachear y almacenar indefinidamente**. La licencia de *Permanent Geocoding* limita
los resultados a uso propio personal o del negocio y **prohíbe su distribución o
sublicencia**: no podemos revender el dataset ni exponer un endpoint de geocodificación
a terceros; sí podemos usar las coordenadas dentro de nuestro producto para mostrar la
ubicación de un establecimiento.

**Respuesta v6.** `features[].properties.coordinates` trae `longitude`, `latitude` y
`accuracy` (`rooftop`, `parcel`, `point`, `interpolated`, `approximate`,
`intersection`); `properties.context.place.name` da la ciudad; `match_code.confidence`
(`exact`, `high`, `medium`, ...) permite descartar coincidencias débiles.

**Veredicto.** Es el único de los dos que permite almacenar el resultado de forma
permanente y usarlo en un mapa que no sea del propio proveedor.

## Comparación

| Criterio | Google Geocoding | Mapbox Geocoding v6 |
|---|---|---|
| Coste a 1.000 altas | USD 0 (dentro de 10.000 gratis/mes) | USD 5 (permanent, una vez) |
| Coste a 10.000 altas | USD 0 (dentro del tramo gratis) | USD 50 |
| Almacenamiento indefinido | No para un catálogo compartido (§6.3.2) | Sí, con `permanent=true` |
| Uso con mapa no-Google | Prohibido (§6.2) | Permitido |
| Cobertura urbana en Colombia | Muy buena | Buena |
| Direcciones rurales/informales | Buena | Limitada |
| Límite por defecto | 3.000 consultas/min | 1.000 consultas/min |
| Requisito de facturación | Cuenta de facturación | Tarjeta o contrato enterprise |
| Riesgo principal | Incumplimiento de términos | Precisión en direcciones difíciles |

## Decisión

Se adopta **Mapbox Geocoding API v6 en modo *permanent* (`permanent=true`)** para
geocodificar la dirección de los establecimientos.

La decisión se apoya en:

1. **Almacenamiento.** *Permanent geocoding* está diseñado para guardar resultados
   indefinidamente. Es el requisito R1 y el que descarta a Google: su §6.3.2 no permite
   reutilizar la ubicación de un establecimiento entre varios usuarios, y §6.2 impide
   usar sus datos con un mapa que no sea de Google.
2. **Coste.** El gasto es marginal y acotado: 1.000 establecimientos cuestan USD 5 en
   total, no al mes. No hay tramo gratuito en *permanent*, pero tampoco sorpresas por
   picos de tráfico.
3. **Operación.** Una sola llamada por alta, 1.000 rpm de límite y una API key de
   servidor. No requiere SDK ni dependencia en el cliente.
4. **Cobertura.** Google es mejor en direcciones rurales; se acepta el intercambio
   porque el producto puede corregir el pin manualmente y porque la mayoría de los
   establecimientos están en ciudades. La cobertura se validará antes de implementar
   (ver Consecuencias).

### Variables de entorno

| Variable | Valor | Obligatoria | Descripción |
|---|---|---|---|
| `GEOCODING_PROVIDER` | `mapbox` | No (por defecto `mapbox` en el código de integración) | Proveedor activo. `google` queda reservado, no implementado. |
| `GEOCODING_API_KEY` | token secreto de Mapbox (`sk.*`) | Sí para geocodificar | Clave de servidor. Sin ella, el establecimiento se guarda sin coordenadas. |

**Dónde queda la clave.**

- En desarrollo, en el `.env` local (nunca versionado) o en el gestor de secretos del
  entorno.
- En staging y producción, en el almacén de secretos del despliegue (por ejemplo,
  *GitHub Actions secrets* o las variables de entorno del proveedor de hosting),
  inyectada en runtime.
- Una clave distinta por entorno, con permisos limitados a Geocoding. Sin permisos de
  escritura, tiles ni estilos.
- Rotación cada 180 días y de inmediato ante cualquier sospecha de exposición.
- Nunca se registra en logs; si se loguea la petición, se redacta el token.
- Nunca se expone en el frontend ni en apps móviles: no debe llevar prefijos tipo
  `VITE_`, `NEXT_PUBLIC_` o `EXPO_PUBLIC_`.

`.env.example` documenta ambas variables comentadas, sin valores reales.

### Contrato de integración (no implementado en este ADR)

```http
GET https://api.mapbox.com/search/geocode/v6/forward
  ?q=Calle%20123%20%2345-67%2C%20Bogot%C3%A1
  &country=co
  &language=es
  &permanent=true
  &types=address,street,place,locality
  &access_token={GEOCODING_API_KEY}
```

Mapeo propuesto:

- `latitude` / `longitude`: `properties.coordinates.latitude` y
  `properties.coordinates.longitude`.
- `city`: `properties.context.place.name`; si falta, `locality` o `district`.
- Precisión: `properties.coordinates.accuracy`. Se aceptan `rooftop`, `parcel`,
  `point`, `interpolated` e `intersection`; `approximate` se guarda solo si el
  establecimiento confirma el pin.
- Se descartan resultados con `feature_type` `country`, `region` o `postcode`, y los
  que tengan `match_code.confidence` menor que `medium`.
- Timeout de 3 s; un reintento ante 429 o 5xx con backoff; *circuit breaker* para no
  encolar llamadas durante una caída del proveedor.

## Política de fallo

La dirección es el dato autoritativo; las coordenadas son un enriquecimiento.

1. El alta o edición guarda primero la dirección y responde sin esperar al geocoder
   (o con un timeout corto). **El fallo del geocoder nunca falla el alta.**
2. Si el proveedor responde con timeout, 429, 5xx, sin resultados o con precisión
   insuficiente, el establecimiento queda con `latitude = null`,
   `longitude = null` y `geocoding_status = 'pending'`.
3. Un worker reintenta aparte con backoff exponencial: 1 h, 6 h, 24 h y 72 h (máximo
   cuatro intentos). Después pasa a `geocoding_status = 'failed'` y se muestra en el
   panel de administración para corregir la dirección o fijar el pin a mano.
4. Solo se vuelve a geocodificar si cambió la dirección o la ciudad, o si las
   coordenadas siguen vacías. Se usa un hash de la dirección normalizada para evitar
   llamadas duplicadas.
5. No se inventan coordenadas de respaldo (por ejemplo, el centro de Bogotá). `null`
   significa "sin ubicación"; las consultas de cercanía excluyen esos registros.
6. Si el proveedor está caído de forma global, el *circuit breaker* pausa los
   reintentos y estos se reanudan cuando el servicio vuelve.

## Privacidad

- **Minimización.** Solo se envía al geocoder la dirección del establecimiento y la
  ciudad; nunca el nombre del propietario, correo, teléfono, datos de reservas ni la
  ubicación del jugador. La llamada es servidor a servidor: Mapbox ve la IP de nuestra
  API, no la del usuario final.
- **Datos personales.** La dirección de un establecimiento es un dato de negocio, pero
  en personas naturales o locales dentro de viviendas puede identificar a una persona.
  Se trata como dato personal: se informa en la política de privacidad, se apoya en la
  autorización aceptada al registrar el establecimiento y se limita al fin de ubicar el
  local en el mapa.
- **Transferencia internacional.** Mapbox procesa y sirve datos desde Estados Unidos.
  Se debe firmar su DPA (con cláusulas contractuales tipo) y declarar la transferencia
  en la política de privacidad, conforme a la Ley 1581 de 2012 y el Decreto 1377 de
  2013.
- **Retención.** Las coordenadas se conservan mientras el establecimiento esté activo.
  Al eliminarlo o anonimizarlo, se eliminan también su ciudad y coordenadas.
- **Exhibición.** El pin exacto se publica para locales comerciales. Para direcciones
  que sean viviendas, el producto puede mostrar solo ciudad/barrio hasta que exista una
  reserva confirmada; es una regla de producto, no del geocoder.

## Consecuencias

### Positivas

- Coordenadas durables y consultables por cercanía sin volver a llamar al proveedor.
- Cumplimiento claro de los términos: *permanent* permite almacenar y no exige un mapa
  de Mapbox.
- Coste predecible y bajo: USD 5 por cada 1.000 establecimientos geocodificados.
- Una sola clave de servidor, sin SDK ni dependencias nuevas en este cambio.
- El alta no depende de la disponibilidad de un tercero.

### Negativas

- Peor precisión que Google en direcciones rurales, informales o de conjuntos
  cerrados; exigirá corrección manual del pin en algunos casos.
- Dependencia de un proveedor y de su esquema de precios.
- La licencia *permanent* no permite redistribuir el dataset ni ofrecer geocodificación
  a terceros.
- Requiere tarjeta de crédito o contrato enterprise desde el primer uso permanente.
- Hay que capturar o derivar la ciudad además de la dirección; la dirección actual no
  la separa.

### Seguimiento

- Antes de implementar, geocodificar una muestra de 50 direcciones reales de
  establecimientos y medir la precisión (`rooftop`/`point`/`street`). Si menos del 80 %
  alcanza nivel de calle, reabrir esta decisión.
- Migración de datos en una tarea aparte: `city`, `latitude` (Decimal 9,6),
  `longitude` (Decimal 9,6), `geocoding_status`, `geocoded_at`.
- Backfill de establecimientos existentes en una tarea aparte, con el mismo worker y
  la misma política de fallo.
- Revisar si el volumen supera las 500.000 peticiones/mes o si Mapbox cambia la
  licencia de *permanent*.
- Este repositorio no tiene `.gitignore`; confirmar que ningún `.env` real se versiona
  antes de configurar la clave.

## Referencias

- Google Maps Platform, lista de precios de servicios principales:
  <https://developers.google.com/maps/billing-and-pricing/pricing>
- Google Maps Platform, *Maps Service Specific Terms* §6 (Geocoding API):
  <https://cloud.google.com/maps-platform/terms/maps-service-terms>
- Mapbox, Geocoding API v6 (almacenamiento, límites y respuesta):
  <https://docs.mapbox.com/api/search/geocoding/>
- Mapbox, precios (Temporary y Permanent Geocoding):
  <https://www.mapbox.com/pricing/>
- Colombia, Ley 1581 de 2012 y Decreto 1377 de 2013 (protección de datos personales).
