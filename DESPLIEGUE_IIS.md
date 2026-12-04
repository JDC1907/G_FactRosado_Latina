# Publicar Guías de despacho El Rosado en IIS (Windows Server 2022)

Se publica igual que el Campus Latina: IIS recibe las visitas y, mediante **HttpPlatformHandler**, arranca la aplicación Node.js y le pasa las peticiones. IIS la vuelve a levantar sola si se cae o si se reinicia el servidor, así que no hace falta crear un servicio aparte.

```
Navegador ──http(s)──> IIS en 192.168.1.225, puerto 7004
                        └─ HttpPlatformHandler ──http──> Node.js server.js (solo 127.0.0.1)
                                                          ├─ API Syspro :7070  /api/syspro/facturas
                                                          ├─ API Syspro :7070  /api/syspro/viajes
                                                          ├─ API Syspro :7070  /api/syspro/users   (login)
                                                          └─ data\impresiones.json   historial de "ya impreso"
```

## 1. Requisitos (una sola vez)

| Componente | Dónde conseguirlo | Nota |
|---|---|---|
| IIS | Administrador del servidor → Agregar roles → Servidor web (IIS) | Ya existe si el Campus está publicado |
| **HttpPlatformHandler v1.2** | https://www.iis.net/downloads/microsoft/httpplatformhandler | Obligatorio. Ya existe si el Campus está publicado |
| **Node.js 22 LTS o superior** | https://nodejs.org (instalador **.msi**) | Se instala para todos los usuarios, en `C:\Program Files\nodejs` |
| Git | https://git-scm.com/download/win | Para descargar y actualizar el código |
| URL Rewrite 2.1 | https://www.iis.net/downloads/microsoft/url-rewrite | Solo si se usa HTTPS |

Después de instalar Node.js, **cierre y vuelva a abrir PowerShell** para que reconozca el comando `node`.

## 2. Instalar

En PowerShell **como Administrador**:

```powershell
cd C:\inetpub
git clone https://github.com/JDC1907/G_FactRosado_Latina.git
cd G_FactRosado_Latina
powershell -ExecutionPolicy Bypass -File .\deploy\instalar_iis.ps1 -IpLocal 192.168.1.225 -Puerto 7004 -ApiBase http://192.168.1.97:7070 -ApiKey "LA-API-KEY"
```

| Parámetro | Para qué |
|---|---|
| `-Puerto` | Puerto del sitio en IIS. Por defecto **7004**. |
| `-ApiBase` | Dónde está la API Syspro: el servidor **192.168.1.97**, puerto 7070. Si desde el 225 no se llega a esa IP interna, use `http://181.78.203.134:7070`. |
| `-ApiKey` | API key de Syspro. Se guarda solo en `.env`, que no está en git. |
| `-IpPublica` / `-IpLocal` | Solo para mostrar al final las direcciones de acceso. |
| `-AdminClave "..."` | Clave del usuario `admin`. Si se omite y no hay una configurada, se genera una y **se muestra una sola vez** al final. |
| `-Dominio x -Https` | Para usar un dominio con certificado, en lugar de IP y puerto. |

**Lo que hace el script:**
1. Verifica los requisitos (administrador, IIS, HttpPlatformHandler y Node.js).
2. Instala las dependencias con `npm ci`.
3. Crea el `.env` a partir de `.env.example`, con la API key, las URL de la API y el hash de la clave del administrador.
4. Prueba la API key contra la API de usuarios.
5. Genera `web.config` y crea el sitio y el grupo de aplicaciones en IIS, siempre activos y sin tiempo de inactividad.
6. Da permisos al usuario de IIS: lectura en el proyecto, y escritura solo en `data\` y `logs\`.
7. Abre el puerto en el Firewall de Windows y comprueba que el sitio responda.

**Si ya existe un sitio de IIS en el puerto 7004**, el instalador no crea otro: configura ese mismo sitio con su nombre y su grupo de aplicaciones, y lo apunta a la carpeta desde donde se ejecuta. Si ese sitio usa el grupo compartido `DefaultAppPool`, crea uno propio para no afectar a otros sitios.

> Si el proyecto ya está clonado en el servidor, no lo vuelva a clonar: entre a esa carpeta, ejecute `git pull` y corra el instalador desde ahí.

Se puede volver a ejecutar sin riesgo: no borra `data\` ni reemplaza el `.env`; solo actualiza lo que se le pase por parámetro.

**Acceso:**
- desde la red interna: **`http://192.168.1.225:7004`**;
- desde fuera de la empresa: hay que reenviar el puerto 7004 del router o firewall al servidor 192.168.1.225 y usar la IP pública de la empresa.

## 3. Actualizar a una nueva versión

Primero se suben los cambios a GitHub. Después, en el servidor, en PowerShell como Administrador:

```powershell
cd C:\inetpub\G_FactRosado_Latina
powershell -ExecutionPolicy Bypass -File .\deploy\actualizar.ps1
```

El script:
1. respalda `data\impresiones.json` en `data\respaldos\` (guarda los 30 más recientes);
2. hace `git pull`;
3. instala las dependencias;
4. reinicia el sitio.

## 4. Mantenimiento

| Tarea | Cómo |
|---|---|
| Ver errores | `logs\iis-stdout*.log` (salida de Node: inicios de sesión, impresiones, errores de la API) |
| Reiniciar | `Restart-WebAppPool -Name GuiasRosado`, o desde el Administrador de IIS |
| Cambiar la clave de `admin` | Ejecutar de nuevo `instalar_iis.ps1 -AdminClave "NuevaClave"` |
| Cambiar la API key o la URL de la API | Editar `.env` y reiniciar el sitio |
| Respaldar | Copiar `.env` y la carpeta `data\` (historial de impresiones). Todo lo demás está en git |

## 5. Problemas comunes

| Síntoma | Causa probable |
|---|---|
| Error **502.5** / el sitio no arranca | Revise `logs\iis-stdout*.log`. Suele faltar el `.env` o la API key, o Node está instalado solo para un usuario |
| Error **500.19** | Falta HttpPlatformHandler, o la sección `handlers` está bloqueada (el script la desbloquea) |
| "No se pudo conectar con Syspro" | El servidor no llega a la API: revise `-ApiBase` / `SYSPRO_API_URL` en `.env` |
| La API responde **401** | API key incorrecta en `.env` |
| No marca "ya impreso" | El grupo de aplicaciones no puede escribir en `data\`. Vuelva a ejecutar el instalador |
