<#
  Actualiza "Guías de despacho El Rosado" con la última versión del repositorio.
  Ejecutar como Administrador desde la carpeta del proyecto:
    powershell -ExecutionPolicy Bypass -File .\deploy\actualizar.ps1
#>
param([string]$NombreSitio = "GuiasRosado")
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

# 2) Código nuevo
git pull --ff-only
if ($LASTEXITCODE -ne 0) { Write-Host "git pull falló: hay cambios locales en el servidor. Revíselos con 'git status'." -ForegroundColor Red; exit 1 }

# 3) Dependencias
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { Write-Host "No se encontró Node.js." -ForegroundColor Red; exit 1 }
& (Join-Path (Split-Path $node -Parent) "npm.cmd") ci --omit=dev --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { Write-Host "npm ci falló." -ForegroundColor Red; exit 1 }

# 4) Reinicio del sitio (IIS vuelve a levantar Node con el código nuevo)
Import-Module WebAdministration
Restart-WebAppPool -Name $NombreSitio
Write-Host "Guías de despacho actualizado." -ForegroundColor Green
