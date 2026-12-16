#Requires -Version 5.1
<#
.SYNOPSIS
  Runner unificado auditoría estructural post-migrate IT (READ ONLY) — E.2.4.

.DESCRIPTION
  Flujo real (-ExecuteAudit):
    1) URL IT desde portapapeles
    2) identity-preview + pin/TLS
    3) HEAD + MANIFEST respaldo E.2.2
    4) Inventario offline dump (TOC pre-migrate)
    5) Auditoría live READ ONLY (estructura + checksums 60)
    6) finally limpia credenciales

  No migrate · no backfill · no restore · no WRITE_AUTHORIZED.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e2-4-run-post-audit-it.ps1 -OfflineSimulation

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e2-4-run-post-audit-it.ps1 -ExecuteAudit
#>
param(
  [switch]$ExecuteAudit,
  [switch]$OfflineSimulation,
  [switch]$KeepClipboard,
  [string]$BackupManifest = 'C:\Users\Beto\Documents\vesper\backups\fase6-3-7e2-2-pg-it-20261208-133145\MANIFEST.json',
  [string]$ExpectedSha256 = 'e50ba6e0f9ef83fbccf54930648691cc20e5cae61b9748d93313ef6ca84995bc',
  [int]$ExpectedBytes = 246076,
  [string]$ExpectedHead = 'ce78b797970aedd85980c1366f9e29a11d094631'
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$ToolsDir = $PSScriptRoot
$RepoRoot = Split-Path -Parent $ToolsDir
$PreflightJs = Join-Path $ToolsDir 'fase6-3-7e2-1-postgresql-it-preflight.mjs'
$AuditJs = Join-Path $ToolsDir 'fase6-3-7e2-4-post-audit-it.mjs'

$PinnedHost = 'dpg-dc70vra9lscs73br5j0g-a.ohio-postgres.render.com'
$PinnedDb = 'drinkquest_integration_test'
$PinnedUser = 'drinkquest_test_v2'
$SyntheticIt =
  "postgresql://${PinnedUser}:synthetic-not-a-secret@${PinnedHost}:5432/${PinnedDb}?sslmode=require"
$SyntheticProd =
  'postgresql://reader:synthetic-not-a-secret@dpg-drinkquest-db-a.ohio-postgres.render.com:5432/drinkquest?sslmode=require'

Set-Location -LiteralPath $RepoRoot

function Write-Info([string]$Msg) { Write-Host "[e2.4-run-audit] $Msg" }

function Clear-SensitiveState {
  Remove-Item Env:DRINKQUEST_TEST_DATABASE_URL -ErrorAction SilentlyContinue
  Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
  Remove-Item Env:DRINKQUEST_IT_BACKUP_AUTHORIZED -ErrorAction SilentlyContinue
  Remove-Item Env:DRINKQUEST_IT_WRITE_AUTHORIZED -ErrorAction SilentlyContinue
  Remove-Item Env:PGPASSWORD,Env:PGUSER,Env:PGHOST,Env:PGDATABASE,Env:PGPORT -ErrorAction SilentlyContinue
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

function Invoke-PsChildCapture {
  param([string]$File, [string[]]$ChildArgs)
  $prevEa = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $raw = & powershell -NoProfile -ExecutionPolicy Bypass -File $File @ChildArgs 2>&1
    $code = [int]$LASTEXITCODE
  }
  finally { $ErrorActionPreference = $prevEa }
  $text = ($raw | ForEach-Object { [string]$_ }) -join "`n"
  return @{ Code = $code; Out = $text }
}

function Import-ItUrlFromClipboard {
  Write-Info 'Leyendo portapapeles…'
  $raw = (Get-Clipboard -Raw)
  if ($null -eq $raw) { $raw = '' }
  $raw = $raw.Trim()
  if ([string]::IsNullOrWhiteSpace($raw)) { throw 'Portapapeles vacío.' }
  if ($raw -notmatch '^(postgres|postgresql)://') { throw 'URL no postgres.' }
  if ($raw -match 'drinkquest-db' -or $raw -match '/drinkquest([?]|$)') {
    throw 'URL productiva rechazada.'
  }
  if ($raw -notmatch '[?&]sslmode=') {
    if ($raw.Contains('?')) { $raw = $raw + '&sslmode=require' } else { $raw = $raw + '?sslmode=require' }
  }
  $env:DRINKQUEST_TEST_DATABASE_URL = $raw
  Remove-Variable raw -ErrorAction SilentlyContinue
  if (-not $KeepClipboard) { try { Set-Clipboard -Value '' } catch { } }
}

function Assert-ChildInheritsUrl {
  if (-not $env:DRINKQUEST_TEST_DATABASE_URL) { throw 'URL ausente en padre' }
  $tmp = Join-Path $env:TEMP ('dq-e24-prop-' + [guid]::NewGuid().ToString('N') + '.ps1')
  @'
if (-not $env:DRINKQUEST_TEST_DATABASE_URL) { Write-Output 'CHILD_URL=MISSING'; exit 9 }
if ($env:DRINKQUEST_TEST_DATABASE_URL -notmatch 'drinkquest_integration_test') { Write-Output 'CHILD_URL=WRONG'; exit 8 }
Write-Output 'CHILD_URL=OK'; exit 0
'@ | Set-Content -LiteralPath $tmp -Encoding UTF8
  try {
    $out = & powershell -NoProfile -ExecutionPolicy Bypass -File $tmp
    if ($LASTEXITCODE -ne 0) { throw "propagación FAIL: $out" }
    Write-Info ("child_probe=" + ($out | Out-String).Trim())
  }
  finally { Remove-Item $tmp -Force -ErrorAction SilentlyContinue }
}

try {
  Write-Info "ps_version=$($PSVersionTable.PSVersion) node=$(node -v)"
  Write-Info "expected_head=$ExpectedHead"
  Write-Info "backup_manifest=$BackupManifest"
  if (-not (Test-Path $AuditJs)) { throw 'Falta post-audit-it.mjs' }
  if (-not (Test-Path $PreflightJs)) { throw 'Falta preflight' }

  if ($OfflineSimulation) {
    Write-Info 'mode=OfflineSimulation'
    if ($ExecuteAudit) { throw 'OfflineSimulation no admite -ExecuteAudit' }

    Clear-SensitiveState

    if ((Invoke-NodeTool @($AuditJs, '--offline')) -ne 0) {
      throw 'post-audit --offline FAIL'
    }

    # URL IT identity + propagación
    $env:DRINKQUEST_TEST_DATABASE_URL = $SyntheticIt
    Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
    if ((Invoke-NodeTool @($PreflightJs, '--identity-preview')) -ne 0) { throw 'identity IT FAIL' }
    Assert-ChildInheritsUrl

    # Prod rechazo
    $env:DRINKQUEST_TEST_DATABASE_URL = $SyntheticProd
    if ((Invoke-NodeTool @($PreflightJs, '--identity-preview')) -eq 0) { throw 'prod debía fallar' }
    Write-Info 'OK rechazo productivo'

    # Sin -ExecuteAudit
    $need = Invoke-PsChildCapture -File (Join-Path $ToolsDir 'fase6-3-7e2-4-run-post-audit-it.ps1')
    if ($need.Code -eq 0) { throw 'debía exigir -ExecuteAudit' }
    if ($need.Out -notmatch 'Falta -ExecuteAudit') { throw 'mensaje ExecuteAudit ausente' }
    Write-Info 'OK gate ExecuteAudit'

    # WRITE no requerido / no activado en auditoría
    if ($env:DRINKQUEST_IT_WRITE_AUTHORIZED) { throw 'WRITE no debe estar activo en audit offline' }
    Write-Info 'OK sin WRITE_AUTHORIZED'

    # Manifest incorrecto
    $badMan = Join-Path $env:TEMP ('bad-man-e24-' + [guid]::NewGuid().ToString('N') + '.json')
    $badJson = '{ "ok": true, "sha256": "' + ('b' * 64) + '", "bytes": 246076, "dumpFile": "drinkquest_integration_test.pgdump" }'
    [System.IO.File]::WriteAllText($badMan, $badJson, (New-Object System.Text.UTF8Encoding $false))
    $gate = Join-Path $ToolsDir ('_tmp_e24_man_' + [guid]::NewGuid().ToString('N') + '.mjs')
    $pathJs = $badMan.Replace('\', '\\')
    @"
import { assertBackupManifestValid } from './fase6-3-7e2-2-it-guards.mjs';
assertBackupManifestValid('$pathJs', { expectedSha256: '$ExpectedSha256', expectedBytes: $ExpectedBytes });
"@ | Set-Content -LiteralPath $gate -Encoding UTF8
    $manBad = $false
    try {
      if ((Invoke-NodeTool @($gate)) -ne 0) { $manBad = $true }
    } finally {
      Remove-Item $gate -Force -ErrorAction SilentlyContinue
      Remove-Item $badMan -Force -ErrorAction SilentlyContinue
    }
    if (-not $manBad) { throw 'manifest incorrecto debía fallar' }
    Write-Info 'OK manifest incorrecto'

    # HEAD incorrecto
    $g = Join-Path $ToolsDir ('_tmp_e24_head_' + [guid]::NewGuid().ToString('N') + '.mjs')
    "import { assertExpectedHead } from './fase6-3-7e2-2-it-guards.mjs'; assertExpectedHead('0'.repeat(40));" |
      Set-Content $g -Encoding UTF8
    $headBad = $false
    try {
      if ((Invoke-NodeTool @($g)) -ne 0) { $headBad = $true }
    } finally { Remove-Item $g -Force -ErrorAction SilentlyContinue }
    if (-not $headBad) { throw 'HEAD incorrecto debía fallar' }
    Write-Info 'OK HEAD incorrecto'

    # live sin URL → fail
    Remove-Item Env:DRINKQUEST_TEST_DATABASE_URL -ErrorAction SilentlyContinue
    if ((Invoke-NodeTool @($AuditJs, '--live')) -eq 0) { throw 'live sin URL debía fallar' }
    Write-Info 'OK live sin URL rechazado'

    Clear-SensitiveState
    if ($env:DRINKQUEST_TEST_DATABASE_URL) { throw 'URL no limpiada' }
    Write-Info 'OK limpieza secretos'

    Write-Info 'NOTE: dump VALIDADO ≠ restauración PROBADA; preservación total no afirmada offline'
    Write-Info 'OFFLINE_SIMULATION=PASS'
    exit 0
  }

  if (-not $ExecuteAudit) {
    throw 'Falta -ExecuteAudit. No se conectará a PostgreSQL ni se ejecutará auditoría live.'
  }

  # Real READ ONLY
  Import-ItUrlFromClipboard
  Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
  Remove-Item Env:DRINKQUEST_IT_WRITE_AUTHORIZED -ErrorAction SilentlyContinue

  if ((Invoke-NodeTool @($PreflightJs, '--identity-preview')) -ne 0) {
    throw 'identity-preview FAIL'
  }
  Assert-ChildInheritsUrl

  if ((Invoke-NodeTool @($AuditJs, '--offline')) -ne 0) {
    throw 'prechecks offline FAIL antes de live'
  }

  Write-Info 'live READ ONLY audit…'
  if ((Invoke-NodeTool @($AuditJs, '--live')) -ne 0) {
    throw 'post-audit live FAIL'
  }
  Write-Info 'RUN_POST_AUDIT=PASS'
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
