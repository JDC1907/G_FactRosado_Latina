<#
  Actualiza "Guías de despacho El Rosado" con la última versión del repositorio.
  Ejecutar como Administrador desde la carpeta del proyecto:
    powershell -ExecutionPolicy Bypass -File .\deploy\actualizar.ps1
#>
param([string]$NombreSitio = "")
$ErrorActionPreference = "Stop"
$AppDir = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $AppDir

# 1) Respaldo del historial de impresiones (data\) antes de tocar nada
if (Test-Path "data\impresiones.json") {
    New-Item -ItemType Directory -Force -Path "data\respaldos" | Out-Null
    $sello = Get-Date -Format "yyyyMMdd-HHmmss"
    Copy-Item "data\impresiones.json" "data\respaldos\impresiones-$sello.json"
    # Conserva los 30 respaldos más recientes
    Get-ChildItem "data\respaldos\impresiones-*.json" | Sort-Object Name -Descending | Select-Object -Skip 30 | Remove-Item
    Write-Host "Respaldo: data\respaldos\impresiones-$sello.json"
}

# 2) Código nuevo (si el servidor tiene Git; si no, se asume que los archivos se copiaron a mano)
$git = (Get-Command git -ErrorAction SilentlyContinue).Source
if (-not $git) {
    $git = @("$env:ProgramFiles\Git\cmd\git.exe", "${env:ProgramFiles(x86)}\Git\cmd\git.exe", "$env:LOCALAPPDATA\Programs\Git\cmd\git.exe") |
        Where-Object { Test-Path $_ } | Select-Object -First 1
}
if (-not $git) {
    # Git que trae GitHub Desktop (la versión más reciente instalada)
    $git = Get-ChildItem "$env:LOCALAPPDATA\GitHubDesktop\app-*\resources\app\git\cmd\git.exe" -ErrorAction SilentlyContinue |
        Sort-Object FullName -Descending | Select-Object -First 1 -ExpandProperty FullName
}
if ($git -and (Test-Path (Join-Path $AppDir ".git"))) {
    & $git pull --ff-only
    if ($LASTEXITCODE -ne 0) { Write-Host "git pull falló: hay cambios locales en el servidor. Revíselos con 'git status'." -ForegroundColor Red; exit 1 }
} else {
    Write-Host "Git no está instalado (o la carpeta no es un clon de git): se omite 'git pull'." -ForegroundColor Yellow
    Write-Host "Se usan los archivos que ya están en la carpeta; asegúrese de haber copiado la versión nueva." -ForegroundColor Yellow
}

# 3) Dependencias
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { Write-Host "No se encontró Node.js." -ForegroundColor Red; exit 1 }
& (Join-Path (Split-Path $node -Parent) "npm.cmd") ci --omit=dev --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { Write-Host "npm ci falló." -ForegroundColor Red; exit 1 }

# 4) Reinicio del sitio (IIS vuelve a levantar Node con el código nuevo).
#    Se busca el sitio de IIS que apunta a esta carpeta (o el indicado con -NombreSitio).
Import-Module WebAdministration
$sitio = if ($NombreSitio) { Get-Website -Name $NombreSitio } else {
    Get-Website | Where-Object { [Environment]::ExpandEnvironmentVariables($_.physicalPath).TrimEnd('\') -ieq $AppDir.TrimEnd('\') } | Select-Object -First 1
}
if (-not $sitio) { Write-Host "No se encontró el sitio de IIS de esta carpeta. Use -NombreSitio." -ForegroundColor Red; exit 1 }
Restart-WebAppPool -Name $sitio.applicationPool
Write-Host "Sitio '$($sitio.Name)' reiniciado."
Write-Host "Guías de despacho actualizado." -ForegroundColor Green
