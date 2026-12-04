<#
.SYNOPSIS
  Instala o reinstala "Guías de despacho El Rosado" en IIS (Windows Server 2022).

.DESCRIPTION
  Ejecutar en PowerShell COMO ADMINISTRADOR desde la carpeta del proyecto:

    powershell -ExecutionPolicy Bypass -File .\deploy\instalar_iis.ps1 -IpLocal 192.168.1.225 -Puerto 7004 -ApiBase http://192.168.1.97:7070 -ApiKey "LA-API-KEY"

  o con dominio y HTTPS:

    powershell -ExecutionPolicy Bypass -File .\deploy\instalar_iis.ps1 -Dominio guias.latina.com.ec -Https -ApiKey "LA-API-KEY"

  Todos los datos vienen de la API Syspro (puerto 7070):
    - facturas:  api/syspro/facturas
    - viajes:    api/syspro/viajes
    - login:     api/syspro/users

  Es seguro volver a ejecutarlo: no borra el historial de impresiones (data\) ni reemplaza
  un .env existente (solo actualiza la API key / URL si se pasan -ApiKey / -ApiBase,
  y la clave del administrador si se pasa -AdminClave).

  Requisitos previos (ver DESPLIEGUE_IIS.md):
    - IIS instalado
    - HttpPlatformHandler v1.2  https://www.iis.net/downloads/microsoft/httpplatformhandler
    - Node.js 22 LTS o superior instalado (instalador .msi, "para todos los usuarios")
    - Git
    - URL Rewrite (solo si usas -Https, para redirigir http -> https)
#>
param(
    [string]$Dominio = "",
    [string]$IpPublica = "",
    [string]$IpLocal = "",
    [int]$Puerto = 7004,
    [switch]$Https,
    [string]$NombreSitio = "GuiasRosado",
    [string]$Node = "",
    [string]$ApiBase = "",
    [string]$ApiKey = "",
    [string]$AdminClave = ""
)

$ErrorActionPreference = "Stop"
$AppDir = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $AppDir

function Paso($texto) { Write-Host "`n==> $texto" -ForegroundColor Cyan }
function Falla($texto) { Write-Host "`nERROR: $texto" -ForegroundColor Red; exit 1 }

# Cambia CLAVE=valor en .env (también si estaba comentada) o la agrega al final.
function Set-EnvValor($clave, $valor) {
    $ruta = Join-Path $AppDir ".env"
    $texto = [IO.File]::ReadAllText($ruta)
    $linea = "$clave=$valor"
    $re = [regex]"(?m)^#?\s*$clave=.*$"
    if ($re.IsMatch($texto)) { $texto = $re.Replace($texto, [Text.RegularExpressions.MatchEvaluator]{ param($m) $linea }, 1) }
    else { $texto = $texto.TrimEnd() + "`r`n$linea`r`n" }
    [IO.File]::WriteAllText($ruta, $texto, (New-Object Text.UTF8Encoding $false))
}
function Get-EnvValor($clave) {
    $m = [regex]::Match([IO.File]::ReadAllText((Join-Path $AppDir ".env")), "(?m)^$clave=(.*)$")
    if ($m.Success) { return $m.Groups[1].Value.Trim() } else { return "" }
}

# ---------------------------------------------------------------- Comprobaciones
Paso "Comprobando requisitos"
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { Falla "Ejecuta PowerShell como Administrador." }
if (-not (Get-Service W3SVC -ErrorAction SilentlyContinue)) { Falla "IIS no está instalado." }
if (-not (Test-Path "$env:windir\System32\inetsrv\httpPlatformHandler.dll")) {
    Falla "Falta HttpPlatformHandler. Descárgalo de https://www.iis.net/downloads/microsoft/httpplatformhandler e instálalo."
}
$tieneRewrite = Test-Path "$env:windir\System32\inetsrv\rewrite.dll"
if ($Https -and -not $tieneRewrite) {
    Write-Host "Aviso: URL Rewrite no está instalado; no se agregará la redirección http -> https." -ForegroundColor Yellow
}
if (-not $Node) {
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if (-not $cmd) { Falla "No se encontró Node.js. Instala Node.js 22 LTS (o superior) desde https://nodejs.org con el instalador .msi." }
    $Node = $cmd.Source
}
$verNode = (& $Node -p "process.versions.node").Trim()
if ([version]$verNode -lt [version]"21.7") { Falla "Se requiere Node.js 22 LTS o superior (encontrado $verNode)." }
if ($Node -like "*\Users\*") {
    Write-Host "Aviso: Node está instalado en una carpeta de usuario ($Node). IIS podría no tener acceso; instálalo con el .msi para todos los usuarios." -ForegroundColor Yellow
}
$NodeDir = Split-Path $Node -Parent
$Npm = Join-Path $NodeDir "npm.cmd"
if (-not (Test-Path $Npm)) { $Npm = (Get-Command npm -ErrorAction SilentlyContinue).Source }
if (-not $Npm) { Falla "No se encontró npm junto a Node.js." }
Write-Host "Node $verNode -> $Node"

# ---------------------------------------------------------------- Dependencias
Paso "Instalando dependencias (npm ci)"
& $Npm ci --omit=dev --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { Falla "No se pudieron instalar las dependencias (npm ci). ¿El servidor tiene salida a internet?" }

# ---------------------------------------------------------------- Archivo .env
if (-not (Test-Path ".env")) {
    Paso "Creando .env de producción a partir de .env.example"
    Copy-Item ".env.example" ".env"
} else {
    Write-Host ".env ya existe: se conserva."
}
if ($ApiBase) {
    $ApiBase = $ApiBase.TrimEnd("/")
    Set-EnvValor "SYSPRO_API_URL" "$ApiBase/api/syspro/facturas"
    Set-EnvValor "SYSPRO_VIAJES_URL" "$ApiBase/api/syspro/viajes"
    Set-EnvValor "SYSPRO_USERS_URL" "$ApiBase/api/syspro/users"
}
if ($ApiKey) { Set-EnvValor "SYSPRO_API_KEY" $ApiKey }
if (-not (Get-EnvValor "SYSPRO_API_KEY")) {
    Falla "Falta la API key de Syspro. Vuelve a ejecutar con -ApiKey ""LA-API-KEY"" (o escríbela en .env, SYSPRO_API_KEY)."
}

# Clave del administrador local: solo se guarda el hash (scrypt), nunca la clave.
$claveNueva = ""
if ($AdminClave) { $claveNueva = $AdminClave }
elseif (-not (Get-EnvValor "ADMIN_CLAVE_HASH")) {
    $chars = "ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789".ToCharArray()
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    $bytes = New-Object byte[] 12; $rng.GetBytes($bytes)
    $p = ($bytes | ForEach-Object { $chars[$_ % $chars.Length] }) -join ""
    $claveNueva = "Latina-$($p.Substring(0,4))-$($p.Substring(4,4))-$($p.Substring(8,4))"
}
if ($claveNueva) {
    if ($claveNueva.Length -lt 10) { Falla "La clave del administrador debe tener al menos 10 caracteres." }
    $linea = (& $Node "scripts\clave-admin.js" $claveNueva | Select-Object -Last 1)
    if ($linea -notmatch '^ADMIN_CLAVE_HASH=scrypt\$') { Falla "No se pudo generar la clave del administrador." }
    if (-not (Get-EnvValor "ADMIN_USUARIO")) { Set-EnvValor "ADMIN_USUARIO" "admin" }
    Set-EnvValor "ADMIN_CLAVE_HASH" ($linea -replace "^ADMIN_CLAVE_HASH=", "")
}

# ---------------------------------------------------------------- Prueba de la API
Paso "Probando la API de Syspro"
$urlUsers = Get-EnvValor "SYSPRO_USERS_URL"
try {
    $body = @{ user = "prueba_instalacion"; pass = "x"; ApiKey = (Get-EnvValor "SYSPRO_API_KEY") } | ConvertTo-Json
    Invoke-RestMethod -Uri $urlUsers -Method Post -ContentType "application/json" -Body $body -TimeoutSec 20 | Out-Null
    Write-Host "API de usuarios responde y acepta la API key ($urlUsers)." -ForegroundColor Green
} catch {
    $code = $_.Exception.Response.StatusCode.value__
    if ($code -eq 401) { Falla "La API rechazó la API key (401). Revisa SYSPRO_API_KEY en .env." }
    Write-Host "Aviso: no se pudo probar la API ($urlUsers): $($_.Exception.Message)" -ForegroundColor Yellow
}

# ---------------------------------------------------------------- web.config
Paso "Generando web.config"
New-Item -ItemType Directory -Force -Path data, logs | Out-Null
$redir = ""
if ($Https -and $tieneRewrite) {
    $redir = @"
    <rewrite>
      <rules>
        <rule name="Redirigir a HTTPS" stopProcessing="true">
          <match url="(.*)" />
          <conditions><add input="{HTTPS}" pattern="off" ignoreCase="true" /></conditions>
          <action type="Redirect" url="https://{HTTP_HOST}/{R:1}" redirectType="Permanent" />
        </rule>
      </rules>
    </rewrite>
"@
}
$plantilla = Get-Content "deploy\web.config.plantilla" -Raw -Encoding UTF8
$webConfig = $plantilla.Replace("{{NODE}}", $Node).Replace("{{HTTPS_REDIRECT}}", $redir)
[IO.File]::WriteAllText((Join-Path $AppDir "web.config"), $webConfig, (New-Object Text.UTF8Encoding $false))

# ---------------------------------------------------------------- IIS
Paso "Configurando IIS (sitio '$NombreSitio')"
Import-Module WebAdministration
& "$env:windir\System32\inetsrv\appcmd.exe" unlock config -section:system.webServer/handlers | Out-Null
# Si ya existe un sitio en este puerto (por ejemplo, creado a mano), se reutiliza ese sitio.
$existente = Get-Website | Where-Object {
    $_.bindings.Collection | Where-Object { $_.protocol -eq "http" -and $_.bindingInformation -like "*:${Puerto}:*" }
} | Select-Object -First 1
if ($existente -and $existente.Name -ne $NombreSitio) {
    Write-Host "Ya existe el sitio '$($existente.Name)' en el puerto ${Puerto}: se configura ese mismo sitio." -ForegroundColor Yellow
    $NombreSitio = $existente.Name
}
$sitePath = "IIS:\Sites\$NombreSitio"

# Grupo de aplicaciones: el del sitio existente, salvo el compartido DefaultAppPool (se crea uno propio)
$Pool = $NombreSitio
if (Test-Path $sitePath) {
    $actual = (Get-ItemProperty $sitePath).applicationPool
    if ($actual -and $actual -ne "DefaultAppPool") { $Pool = $actual }
}
$poolPath = "IIS:\AppPools\$Pool"
if (-not (Test-Path $poolPath)) { New-WebAppPool -Name $Pool | Out-Null }
Set-ItemProperty $poolPath -Name managedRuntimeVersion -Value ""
Set-ItemProperty $poolPath -Name startMode -Value "AlwaysRunning"
Set-ItemProperty $poolPath -Name processModel.idleTimeout -Value ([TimeSpan]::Zero)
Set-ItemProperty $poolPath -Name processModel.loadUserProfile -Value $true

if (-not (Test-Path $sitePath)) {
    New-Website -Name $NombreSitio -PhysicalPath $AppDir -ApplicationPool $Pool -Port $Puerto -HostHeader $Dominio | Out-Null
} else {
    Set-ItemProperty $sitePath -Name physicalPath -Value $AppDir
    Set-ItemProperty $sitePath -Name applicationPool -Value $Pool
}
Write-Host "Sitio '$NombreSitio' -> $AppDir (grupo de aplicaciones '$Pool', puerto $Puerto)"

# ---------------------------------------------------------------- Permisos
Paso "Asignando permisos a 'IIS AppPool\$Pool'"
$cuenta = "IIS AppPool\$Pool"
icacls $AppDir /grant "${cuenta}:(OI)(CI)RX" /T /Q | Out-Null
foreach ($dir in "data", "logs") { icacls (Join-Path $AppDir $dir) /grant "${cuenta}:(OI)(CI)M" /T /Q | Out-Null }
icacls $NodeDir /grant "${cuenta}:(OI)(CI)RX" /T /Q | Out-Null

# ---------------------------------------------------------------- Firewall
Paso "Firewall de Windows"
$regla = "Guias Rosado ($Puerto)"
if (-not (Get-NetFirewallRule -DisplayName $regla -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -DisplayName $regla -Direction Inbound -Protocol TCP -LocalPort $Puerto -Action Allow | Out-Null
}
if ($Https -and -not (Get-NetFirewallRule -DisplayName "Guias Rosado (443)" -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -DisplayName "Guias Rosado (443)" -Direction Inbound -Protocol TCP -LocalPort 443 -Action Allow | Out-Null
}

# ---------------------------------------------------------------- Arranque
Paso "Iniciando el sitio"
Restart-WebAppPool -Name $Pool -ErrorAction SilentlyContinue
Start-Website -Name $NombreSitio -ErrorAction SilentlyContinue
Start-Sleep -Seconds 4
$hostPrueba = if ($Dominio) { $Dominio } else { "localhost" }
try {
    $r = Invoke-WebRequest "http://127.0.0.1:$Puerto/login.html" -Headers @{ Host = $hostPrueba } -UseBasicParsing -TimeoutSec 60
    Write-Host "`nSitio respondiendo (HTTP $($r.StatusCode))." -ForegroundColor Green
} catch {
    Write-Host "`nEl sitio aún no responde: $($_.Exception.Message)" -ForegroundColor Yellow
    Write-Host "Revisa logs\iis-stdout*.log"
}

$esquema = if ($Https) { "https" } else { "http" }
$hostPublico = if ($Dominio) { $Dominio } elseif ($IpPublica) { $IpPublica } else { "localhost" }
$puertoUrl = if ($Https -or $Puerto -eq 80) { "" } else { ":$Puerto" }
Write-Host "`nURL: ${esquema}://$hostPublico$puertoUrl" -ForegroundColor Green
if ($IpLocal) { Write-Host "Red interna: http://${IpLocal}:$Puerto" -ForegroundColor Green }
if ($claveNueva -and -not $AdminClave) {
    Write-Host "`nUsuario administrador:  admin" -ForegroundColor Green
    Write-Host "Clave (guárdela; no se vuelve a mostrar):  $claveNueva" -ForegroundColor Green
}
if ($Https) { Write-Host "Falta asociar el certificado SSL al sitio (puerto 443). Ver DESPLIEGUE_IIS.md." -ForegroundColor Yellow }
