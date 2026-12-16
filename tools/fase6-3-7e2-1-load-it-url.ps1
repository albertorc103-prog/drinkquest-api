#Requires -Version 5.1
<#
.SYNOPSIS
  Carga DRINKQUEST_TEST_DATABASE_URL desde el portapapeles sin imprimir secretos.

.DESCRIPTION
  1) En Render → drinkquest-integration-test → Connections → External Database URL
     (copiar al portapapeles; debe incluir usuario drinkquest_test_v2).
  2) Ejecutar este script (resuelve rutas vía $PSScriptRoot; no depende del cwd).
  3) Opcionalmente -RunPreflight para lanzar la prevalidación READ ONLY.

  La vista previa de identidad llama al módulo real en tools/
  (fase6-3-7e2-1-postgresql-it-preflight.mjs --identity-preview).
  NO genera scripts temporales en %TEMP% (evita ERR_MODULE_NOT_FOUND ESM).

  No escribe .env, no imprime la URL, no persiste credenciales.
  Limpia el portapapeles tras cargar (salvo -KeepClipboard).

.EXAMPLE
  Set-Location C:\Users\Beto\Documents\vesper\backend
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e2-1-load-it-url.ps1 -RunPreflight

.EXAMPLE
  # Validación offline PowerShell→Node con URLs sintéticas (sin red / sin clipboard real):
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e2-1-load-it-url.ps1 -OfflineValidation
#>
param(
  [switch]$RunPreflight,
  [switch]$KeepClipboard,
  [switch]$SkipSslEnsure,
  [switch]$OfflineValidation
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

# Rutas ancladas al script (independientes del directorio de invocación).
$ToolsDir = $PSScriptRoot
$RepoRoot = Split-Path -Parent $ToolsDir
$PreflightJs = Join-Path $ToolsDir 'fase6-3-7e2-1-postgresql-it-preflight.mjs'
$IdentityJs = Join-Path $ToolsDir 'db-url-identity.mjs'

if (-not (Test-Path (Join-Path $RepoRoot 'prisma\schema.prisma'))) {
  throw "No se encontró prisma/schema.prisma bajo $RepoRoot"
}
if (-not (Test-Path $PreflightJs)) {
  throw "Falta preflight: $PreflightJs"
}
if (-not (Test-Path $IdentityJs)) {
  throw "Falta db-url-identity: $IdentityJs"
}

Set-Location $RepoRoot

function Clear-ItUrlEnv {
  Remove-Item Env:DRINKQUEST_TEST_DATABASE_URL -ErrorAction SilentlyContinue
}

function Invoke-NodeTool {
  param(
    [Parameter(Mandatory = $true)]
    [string[]]$NodeArgs
  )
  # PS 5.1 + Stop: stderr de Node (console.error) no debe abortar el script.
  # Capturar streams evita mezclar stdout con el exit code al hacer `$x = Fn`.
  $prevEa = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $lines = & node @NodeArgs 2>&1
    $code = [int]$LASTEXITCODE
  }
  finally {
    $ErrorActionPreference = $prevEa
  }
  foreach ($line in @($lines)) {
    Write-Host ([string]$line)
  }
  return $code
}

function Invoke-IdentityPreview {
  Write-Host '[e2.1-load-it] identity-preview vía módulo tools/ (sin archivo temporal)…' -ForegroundColor Cyan
  Write-Host "[e2.1-load-it] preflight_js=$PreflightJs"
  return (Invoke-NodeTool -NodeArgs @($PreflightJs, '--identity-preview'))
}

function Invoke-OfflineSyntheticFlow {
  Write-Host '[e2.1-load-it] offline-synthetic-flow (Node, sin red)…' -ForegroundColor Cyan
  $flowExit = Invoke-NodeTool -NodeArgs @($PreflightJs, '--offline-synthetic-flow')
  if ($flowExit -ne 0) {
    throw "offline-synthetic-flow FAIL exit=$flowExit"
  }

  $fxExit = Invoke-NodeTool -NodeArgs @($PreflightJs, '--checksum-offline-fixtures')
  if ($fxExit -ne 0) {
    throw "checksum-offline-fixtures FAIL exit=$fxExit"
  }

  # identity-preview no debe depender de Prisma/.env
  Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
  $env:DRINKQUEST_TEST_DATABASE_URL = 'postgresql://drinkquest_test_v2:synthetic-not-a-secret@dpg-dc70vra9lscs73br5j0g-a.ohio-postgres.render.com:5432/drinkquest_integration_test?sslmode=require'
  try {
    $previewOnly = Invoke-NodeTool -NodeArgs @($PreflightJs, '--identity-preview')
    if ($previewOnly -ne 0) { throw "identity-preview isolation FAIL exit=$previewOnly" }
    if ($env:DATABASE_URL) {
      throw 'DATABASE_URL reapareció tras identity-preview (no debe cargar Prisma/.env)'
    }
    Write-Host '[e2.1-load-it] identity-preview sin DATABASE_URL=PASS' -ForegroundColor Green
  }
  finally {
    Clear-ItUrlEnv
    Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
  }

  $baseExit = Invoke-NodeTool -NodeArgs @($PreflightJs, '--baseline-diff-offline')
  if ($baseExit -ne 0) {
    throw "baseline-diff-offline FAIL exit=$baseExit"
  }

  # Flujo completo PowerShell → env → --identity-preview (URLs sintéticas).
  $itUrl = 'postgresql://drinkquest_test_v2:synthetic-not-a-secret@dpg-dc70vra9lscs73br5j0g-a.ohio-postgres.render.com:5432/drinkquest_integration_test?sslmode=require'
  $prodUrl = 'postgresql://reader:synthetic-not-a-secret@dpg-drinkquest-db-a.ohio-postgres.render.com:5432/drinkquest?sslmode=require'

  Write-Host '[e2.1-load-it] PS→Node: aceptar IT sintética…' -ForegroundColor Cyan
  $env:DRINKQUEST_TEST_DATABASE_URL = $itUrl
  try {
    $code = Invoke-IdentityPreview
    if ($code -ne 0) { throw "IT sintética debía PASS; exit=$code" }
  }
  finally {
    Clear-ItUrlEnv
  }

  Write-Host '[e2.1-load-it] PS→Node: rechazar prod sintética…' -ForegroundColor Cyan
  $env:DRINKQUEST_TEST_DATABASE_URL = $prodUrl
  try {
    $code = Invoke-IdentityPreview
    if ($code -eq 0) { throw 'Prod sintética debía FAIL' }
    Write-Host "[e2.1-load-it] prod_reject_exit=$code (esperado ≠0)" -ForegroundColor Green
  }
  finally {
    Clear-ItUrlEnv
  }

  Write-Host '[e2.1-load-it] OFFLINE_VALIDATION=PASS' -ForegroundColor Green
}

try {
  if ($OfflineValidation) {
    Invoke-OfflineSyntheticFlow
    exit 0
  }

  Write-Host '[e2.1-load-it] Leyendo portapapeles…' -ForegroundColor Cyan
  $raw = (Get-Clipboard -Raw)
  if ($null -eq $raw) { $raw = '' }
  $raw = $raw.Trim()

  if ([string]::IsNullOrWhiteSpace($raw)) {
    throw 'Portapapeles vacío. Copie la External Database URL de drinkquest-integration-test en Render.'
  }

  if ($raw -notmatch '^(postgres|postgresql)://') {
    throw 'El portapapeles no parece una URL postgres/postgresql. Abortado sin asignar.'
  }

  # Rechazo superficial (sin imprimir URL): patrones de producción.
  if ($raw -match 'drinkquest-db' -or $raw -match '/drinkquest([?]|$)') {
    throw 'Patrón de producción detectado en la URL. Use únicamente drinkquest_integration_test.'
  }

  if (-not $SkipSslEnsure) {
    if ($raw -notmatch '[?&]sslmode=') {
      if ($raw.Contains('?')) { $raw = $raw + '&sslmode=require' }
      else { $raw = $raw + '?sslmode=require' }
      Write-Host '[e2.1-load-it] sslmode=require añadido (no estaba en la URL).' -ForegroundColor Yellow
    }
  }

  # Asignación solo a variables de proceso de esta sesión.
  $env:DRINKQUEST_TEST_DATABASE_URL = $raw
  Remove-Variable raw -ErrorAction SilentlyContinue

  $previewExit = Invoke-IdentityPreview
  if ($previewExit -ne 0) {
    Clear-ItUrlEnv
    throw 'Identidad previa FAIL — variable no conservada. Verifique External URL de IT.'
  }

  if (-not $KeepClipboard) {
    $cleared = $false
    try {
      Set-Clipboard -Value ' '
      Set-Clipboard -Value ''
      $cleared = $true
    } catch {
      try {
        cmd.exe /c 'echo.| clip' | Out-Null
        $cleared = $true
      } catch {
        $cleared = $false
      }
    }
    if (-not $cleared) {
      Write-Host '[e2.1-load-it] AVISO: no se pudo limpiar portapapeles (no bloquea). Borre manualmente si quedó la URL.' -ForegroundColor Yellow
    }
  }

  Write-Host '[e2.1-load-it] DRINKQUEST_TEST_DATABASE_URL cargada en esta sesión (no impresa).' -ForegroundColor Green

  if ($RunPreflight) {
    Write-Host '[e2.1-load-it] Ejecutando preflight READ ONLY…' -ForegroundColor Cyan
    $preflightExit = Invoke-NodeTool -NodeArgs @($PreflightJs)
    exit $preflightExit
  }

  Write-Host "[e2.1-load-it] Siguiente: node `"$PreflightJs`"" -ForegroundColor Cyan
  Write-Host '[e2.1-load-it] Al terminar: Remove-Item Env:DRINKQUEST_TEST_DATABASE_URL' -ForegroundColor Cyan
}
catch {
  Clear-ItUrlEnv
  throw
}
