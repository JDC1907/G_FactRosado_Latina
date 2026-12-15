# Guías de despacho consolidadas — Corporación El Rosado

Sistema de **Industrial Latina** e **Induless**. Genera **una sola hoja por tienda** con todas sus facturas, en lugar de entregar n facturas sueltas.
En la hoja va, por cada factura, el **código de barras de su orden de compra**, para que el encargado de la tienda escanee desde ella.

## Qué hace

1. Consulta las facturas en la API de Syspro (`/api/syspro/facturas`), **día por día**.
   - La fecha consultada se usa como **fecha de la factura**, porque la API no la envía.
   - Si la API falla en algún día, los demás días igual se muestran y la pantalla avisa qué días fallaron.
2. Cada factura viene cruzada con su **orden de compra** (match factura ↔ OC) y se agrupa por **tienda** y por **ruta** (según `config/rutas.json`).
3. Valida el cruce y marca alertas:
   - factura sin OC;
   - OC repetida;
   - OC usada en otra tienda;
   - tienda sin ruta.
4. Imprime o guarda en PDF:
   - **Guía de entrega consolidada** por tienda. Lleva logo, Nº de guía, tienda, ruta, período, tabla de facturas con código de barras de la OC, subtotal / IVA / total, casilla "Recibido", bultos, observaciones y firmas de transportista y tienda.
   - **Hoja de ruta** para el chofer: lista de tiendas de la ruta, guías, facturas, totales, hora de llegada y firma.
5. Exporta CSV de lo seleccionado.

## Viajes, choferes e impresiones

- **Buscar por fecha de viaje (chofer)** es el modo por defecto. Se elige el día del viaje y el sistema trae de `POST /api/syspro/viajes` los viajes de ese día que tienen entregas a El Rosado. Luego busca esas facturas en la API de facturas, aunque se hayan emitido días antes.
- **Buscar por fecha de factura** es el modo anterior. Cada factura muestra además el viaje y el chofer que la llevan, si ya tiene uno.
- **Cruce:** número de factura del viaje (`0765973`) = factura (`000000000765973`). La orden de compra coincide con `customerPoNumber`.
- **Filtros:**
  - chofer / placa;
  - nº de viaje;
  - estado de impresión (pendientes o ya impresas);
  - búsqueda libre por tienda, OC, factura, chofer, placa o nº de viaje.
- **Agrupar por viaje:** cada viaje es una sección, con un botón «Imprimir viaje» y una **hoja de viaje** que lleva el chofer y la placa ya llenos.
- **Viaje = camión del día.** En Syspro cada razón social numera sus viajes por separado: Latina usa los 84xx e Induless los 25xx. Pero el mismo camión, con la misma placa y la misma fecha de viaje, lleva las facturas de las dos. El sistema une esos viajes en uno solo («Viaje Nº LAT 8434 · IND 2531»), con una sola hoja de viaje y un solo botón «Imprimir viaje». Se une por placa y no por nombre del chofer, porque el nombre a veces viene escrito distinto en cada empresa.
- **Una guía = tienda + camión.** Si una tienda recibe facturas en dos camiones, sale una hoja para cada uno. Con «Una guía por empresa» marcado, cada razón social tiene su guía con su propio nº de viaje (`LAT-605-V8434`). Si se desmarca, sale una sola guía por tienda con las facturas de las dos empresas.
- **Aviso de impresión:**
  - al imprimir se registra quién y cuándo imprimió cada factura, en `data/impresiones.json`;
  - si se vuelve a abrir una guía ya impresa, aparece un aviso, pero **igual se puede reimprimir**, y la copia sale marcada como **REIMPRESIÓN**;
  - si la impresión se canceló, el registro se puede deshacer desde la notificación.
- **Si la API de facturas falla en un día** (error 500), las facturas de ese día que están en un viaje igual salen en la guía, con la OC y el código de barras, pero **sin montos**.
- **Facturas reubicadas.** Cuando una factura no alcanza en un viaje, la pasan a otro viaje u otro chofer, y en la API aparece en los dos viajes. En **cada consulta**, el sistema:
  - busca también los viajes de los días siguientes al rango, hasta `VIAJES_DIAS_REVISION` días (10 por defecto) y sin pasar de hoy;
  - toma como viaje vigente el **último** en que aparece la factura (por fecha de viaje y luego por número). La guía, el chofer, la placa y los filtros usan solo ese viaje; los anteriores se muestran como «antes: …» en el detalle;
  - en el modo por fecha de viaje, si la factura pasó a un viaje **posterior** a las fechas elegidas, la saca de estas guías y la muestra en un aviso («viaje 8434 → viaje 8522»). Esa factura sale en la guía de su viaje nuevo.
- **Validaciones de cada factura con su viaje vigente** (se muestran como alertas):
  - la OC del viaje (`customerPoNumber`) es distinta de la OC de la factura;
  - la tienda del viaje (`direccionPedido`) es distinta de la tienda de la factura;
  - el viaje tiene fecha anterior a la factura;
  - el mismo número de viaje aparece en la API con más de un chofer, placa o fecha;
  - la factura fue reubicada (indica el viaje y el chofer anteriores).

## Acceso (login)

- Se ingresa con el **usuario y contraseña de Syspro**, igual que en el Campus Latina. Endpoint: `POST /api/syspro/users`.
- **Puede entrar cualquier usuario que la API de usuarios valide.** No hay una lista fija de usuarios en este sistema: los usuarios y sus claves se administran en Syspro / LATINASOFT.
- Este sistema **no guarda contraseñas**: las valida contra Syspro en cada ingreso.
- La sesión dura `SESION_HORAS` (10 h por defecto).
- Tras 5 intentos fallidos, el usuario queda bloqueado 5 minutos.
- Cada guía impresa muestra quién la emitió.
- **Administrador local** (`ADMIN_USUARIO`, por defecto `admin`):
  - entra sin Syspro;
  - su contraseña se guarda solo como hash scrypt en `ADMIN_CLAVE_HASH`;
  - para cambiarla, se ejecuta `node scripts/clave-admin.js "NuevaClave"`, se pega la línea que imprime en `.env` y se reinicia el sistema.
- La pantalla de ingreso tiene una intro animada con el logo de Corporación El Rosado. Se muestra una vez por sesión del navegador y se salta con un clic o una tecla.

## Instalación

> **Servidor (Windows Server / IIS):** ver [DESPLIEGUE_IIS.md](DESPLIEGUE_IIS.md). Allí se explica la instalación con `deploy\instalar_iis.ps1` y las actualizaciones con `deploy\actualizar.ps1`.

**En un equipo local (para desarrollo):**

Requiere Node.js 21 o superior.

```bash
npm install
copy .env.example .env      # y completar SYSPRO_API_KEY
npm start                   # http://localhost:3000
```

En Windows también se puede ejecutar `iniciar.bat`.

## Configuración

| Archivo | Para qué |
|---|---|
| `.env` | URL y API key de Syspro, puerto, simbología del código de barras (`BARCODE_FORMAT`). **No se sube a git.** |
| `config/rutas.json` | Rutas y tiendas (código y nombre), en el orden de visita. Para mover una tienda de ruta, se edita aquí. |
| `config/empresas.json` | Nombre, prefijo de guía, RUC, dirección y logo de cada empresa. |

### Código de barras de la orden de compra

Por defecto es **Code 128** con el número de OC (10 dígitos), legible por cualquier lector.
Si la orden de compra de El Rosado usa otra simbología, se cambia `BARCODE_FORMAT` en `.env`. Valores posibles: `CODE39`, `ITF` o `EAN13`.

### Diseño de los códigos en la guía

Cada factura es un bloque que no se parte entre páginas:

| Factura | Códigos para escanear | Valores |
|---|---|---|
| Nº como en el RIDE (`001-001-000768761`) y fecha | ① Orden de compra<br>② Clave de acceso SRI | Subtotal, IVA, total |

- Los dos códigos van **apilados, nunca lado a lado**, cada uno en su recuadro y separados 4 mm. Así la línea del lector no cruza los dos a la vez.
- Cada código tiene margen blanco (zona de silencio) de al menos 3 mm a cada lado.
- Todos tienen el mismo grosor de barra (0,28 mm), así que se leen con la misma facilidad.

### Código de barras de la clave de acceso

Cada factura lleva el código de barras de su **clave de acceso del SRI**. Son los 49 dígitos que llegan en el campo `claveAcceso` de la API de facturas, en **Code 128**, igual que en la factura electrónica. Así la tienda escanea en la misma hoja la OC y la clave de acceso.

El sistema revisa cada clave y marca una alerta en estos casos:
- la factura no trae clave;
- la clave no tiene 49 dígitos;
- el dígito verificador (módulo 11) no cuadra;
- el secuencial de la clave no coincide con el número de factura.

La clave también sirve para buscar en el filtro de texto (desde 10 dígitos) y se incluye en el CSV.

## Campos que conviene agregar a la API

La API hoy no envía la fecha de la factura ni cantidades. La fecha se obtiene consultando día por día. Las cantidades aparecen como columnas en la guía en cuanto la API las devuelva.

| Campo sugerido | Uso en la guía |
|---|---|
| `fechaFactura` (`YYYYMMDD` o `YYYY-MM-DD`) | Opcional: si viene, se usa en vez de la fecha consultada |
| `items` | Nº de ítems (líneas) por factura |
| `unidades` | Total de unidades por factura |
| `bultos` | Bultos por factura (si se registran en bodega) |

## Estructura

```
server.js            backend Express: guarda la API key, llama a Syspro, normaliza y valida
config/              rutas y empresas
public/index.html    pantalla
public/app.js        agrupación, guías, impresión, CSV
public/styles.css    estilos de pantalla y de impresión A4
public/img/          logos (fondo transparente)
```

## Problema conocido de la API

Para algunos días (por ejemplo el 20/11/2026 y el 24/11/2026) la API responde
`500 — Invalid length parameter passed to the LEFT or SUBSTRING function`.
Es un error de SQL en el servidor: algún registro de esos días tiene un campo más corto de lo esperado.
Hay que corregirlo en la API. Mientras tanto, las facturas de esos días no aparecen.
