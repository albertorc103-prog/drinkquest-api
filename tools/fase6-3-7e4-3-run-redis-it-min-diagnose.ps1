#Requires -Version 5.1
<#
.SYNOPSIS
  Diagnóstico mínimo Redis IT por etapas (E.4.3c). Independiente de R1-R8.

.DESCRIPTION
  -OfflineSimulation: sin red.
  -ExecuteMinDiagnose: identity→TCP→TLS+SNI→AUTH/ready→PING→disconnect.
  URL solo desde portapapeles. Sin escrituras Redis. Sin .env/REDIS_URL.
#>
param(
  [switch]$ExecuteMinDiagnose,
  [switch]$OfflineSimulation,
  [switch]$KeepClipboard,
  [switch]$DisableReadyCheck,
  [int]$TimeoutMs = 15000,
  [string]$ExpectedRedisHost = 'ohio-keyvalue.render.com',
  [string]$ExpectedRedisServiceId = '',
  [string]$ExpectedHead = 'ce78b797970aedd85980c1366f9e29a11d094631'
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$ToolsDir = $PSScriptRoot
$RepoRoot = Split-Path -Parent $ToolsDir
$DiagJs = Join-Path $ToolsDir 'fase6-3-7e4-3-redis-it-min-diagnose.mjs'
$PinnedHost = 'ohio-keyvalue.render.com'

Set-Location -LiteralPath $RepoRoot

function Write-Info([string]$Msg) { Write-Host "[e4.3-min-diag-run] $Msg" }

function Clear-SensitiveState {
  Remove-Item Env:DRINKQUEST_REDIS_IT_URL -ErrorAction SilentlyContinue
  Remove-Item Env:DRINKQUEST_IT_REDIS_MIN_DIAG_AUTHORIZED -ErrorAction SilentlyContinue
  Remove-Item Env:REDIS_URL -ErrorAction SilentlyContinue
  if (-not $KeepClipboard) {
    try { Set-Clipboard -Value ' '; Set-Clipboard -Value '' } catch {
      try { cmd.exe /c 'echo.| clip' | Out-Null } catch { }
    }
  }
}

function Invoke-NodeTool([string[]]$NodeArgs) {
  $prevEa = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $lines = & node @NodeArgs 2>&1
    $code = [int]$LASTEXITCODE
  }
  finally { $ErrorActionPreference = $prevEa }
  foreach ($line in @($lines)) { Write-Host ([string]$line) }
  return $code
}

function Import-RedisUrlFromClipboard {
  Write-Info 'Leyendo URL Redis IT desde portapapeles...'
  $raw = (Get-Clipboard -Raw)
  if ($null -eq $raw) { $raw = '' }
  $raw = $raw.Trim()
  if ([string]::IsNullOrWhiteSpace($raw)) { throw 'Portapapeles vacío.' }
  if ($raw -notmatch '^rediss://') { throw 'REDIS URL debe ser rediss:// (TLS obligatorio).' }
  if ($raw -match 'drinkquest-api' -or $raw -match 'production' -or $raw -match 'prod') {
    throw 'URL potencialmente productiva rechazada.'
  }
  $env:DRINKQUEST_REDIS_IT_URL = $raw
  Remove-Variable raw -ErrorAction SilentlyContinue
  if (-not $KeepClipboard) { try { Set-Clipboard -Value '' } catch { } }
}

try {
  Write-Info "ps_version=$($PSVersionTable.PSVersion) node=$(node -v)"
  Write-Info "expected_head=$ExpectedHead"
  Write-Info "timeout_ms=$TimeoutMs"

  if (-not (Test-Path -LiteralPath $DiagJs)) { throw 'Falta min-diagnose E.4.3c' }

  if ($OfflineSimulation) {
    Write-Info 'mode=OfflineSimulation'
    if ($ExecuteMinDiagnose) { throw 'OfflineSimulation no admite -ExecuteMinDiagnose' }
    Clear-SensitiveState
    if ((Invoke-NodeTool @($DiagJs, '--offline')) -ne 0) { throw 'min-diagnose offline FAIL' }

    $prevEa = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
      $needRaw = & powershell -NoProfile -ExecutionPolicy Bypass -File $PSCommandPath 2>&1
      $needCode = [int]$LASTEXITCODE
    }
    finally { $ErrorActionPreference = $prevEa }
    $needText = ($needRaw | ForEach-Object { [string]$_ }) -join "`n"
    if ($needCode -eq 0) { throw 'debía exigir -ExecuteMinDiagnose' }
    if ($needText -notmatch 'ExecuteMinDiagnose') { throw 'mensaje ExecuteMinDiagnose ausente' }
    Write-Info 'OK gate ExecuteMinDiagnose'

    Clear-SensitiveState
    Write-Info 'OFFLINE_SIMULATION=PASS'
    exit 0
  }

  if (-not $ExecuteMinDiagnose) {
    throw 'Falta -ExecuteMinDiagnose. No se conectará a Redis IT.'
  }
  if ($ExpectedRedisHost.Trim().ToLowerInvariant() -ne $PinnedHost) {
    throw "ExpectedRedisHost debe ser exactamente $PinnedHost"
  }
  if ([string]::IsNullOrWhiteSpace($ExpectedRedisServiceId)) {
    throw 'Falta -ExpectedRedisServiceId (red-… confirmado en Render).'
  }
  if ($ExpectedRedisServiceId -notmatch '^red-[a-z0-9]+$') {
    throw 'ExpectedRedisServiceId formato inválido.'
  }

  Import-RedisUrlFromClipboard
  Remove-Item Env:REDIS_URL -ErrorAction SilentlyContinue
  $env:DRINKQUEST_IT_REDIS_MIN_DIAG_AUTHORIZED = '1'

  $nodeArgs = @(
    $DiagJs, '--live',
    '--expected-host', $ExpectedRedisHost,
    '--expected-service-id', $ExpectedRedisServiceId,
    '--timeout-ms', [string]$TimeoutMs
  )
  if ($DisableReadyCheck) {
    $nodeArgs += @('--ready-check', '0')
    Write-Info 'ready_check=disabled (comparación diagnóstica)'
  } else {
    Write-Info 'ready_check=enabled'
  }

  if ((Invoke-NodeTool $nodeArgs) -ne 0) { throw 'MIN_DIAG_LIVE FAIL' }
  Write-Info 'RUN_MIN_DIAG=PASS'
  exit 0
}
catch {
  Write-Info ("FAIL: " + $_.Exception.Message)
  throw
}
finally {
  Clear-SensitiveState
  Write-Info 'finally: credenciales/portapapeles limpiados'
}
