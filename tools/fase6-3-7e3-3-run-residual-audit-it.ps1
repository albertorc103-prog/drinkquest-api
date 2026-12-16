#Requires -Version 5.1
<#
.SYNOPSIS
  Runner unificado auditoría residual E.3.3 (READ ONLY) + prep detectOpenHandles.

.DESCRIPTION
  -OfflineSimulation: gates offline sin PostgreSQL.
  -ExecuteAudit: auditoría residual live RO (exige URL portapapeles).
  -PrepareDetectOpenHandles: imprime comando diagnóstico jest (NO ejecuta).

  No borra fixtures · no procesa jobs · no jest de las 11 · no workers.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e3-3-run-residual-audit-it.ps1 -OfflineSimulation

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e3-3-run-residual-audit-it.ps1 -ExecuteAudit
#>
param(
  [switch]$ExecuteAudit,
  [switch]$OfflineSimulation,
  [switch]$PrepareDetectOpenHandles,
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
$AuditJs = Join-Path $ToolsDir 'fase6-3-7e3-3-residual-audit-it.mjs'

$PinnedHost = 'dpg-dc70vra9lscs73br5j0g-a.ohio-postgres.render.com'
$PinnedDb = 'drinkquest_integration_test'
$PinnedUser = 'drinkquest_test_v2'
$SyntheticIt =
  "postgresql://${PinnedUser}:synthetic-not-a-secret@${PinnedHost}:5432/${PinnedDb}?sslmode=require"
$SyntheticProd =
  'postgresql://reader:synthetic-not-a-secret@dpg-drinkquest-db-a.ohio-postgres.render.com:5432/drinkquest?sslmode=require'

Set-Location -LiteralPath $RepoRoot

function Write-Info([string]$Msg) { Write-Host "[e3.3-run-audit] $Msg" }

function Clear-SensitiveState {
  Remove-Item Env:DRINKQUEST_TEST_DATABASE_URL -ErrorAction SilentlyContinue
  Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
  Remove-Item Env:DRINKQUEST_IT_BACKUP_AUTHORIZED -ErrorAction SilentlyContinue
  Remove-Item Env:DRINKQUEST_IT_WRITE_AUTHORIZED -ErrorAction SilentlyContinue
  Remove-Item Env:DRINKQUEST_IT_DESTRUCTIVE_TEST_AUTHORIZED -ErrorAction SilentlyContinue
  Remove-Item Env:ACCOUNT_DELETION_IT,Env:COMMERCIAL_LEADS_IT -ErrorAction SilentlyContinue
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

function Show-DetectOpenHandlesCommand {
  Write-Info '=== DIAGNÓSTICO detectOpenHandles (NO ejecutado por este switch) ==='
  Write-Info 'Requisitos: URL IT en portapapeles; luego cargar env como E.3.1 ExecuteTests.'
  Write-Host @'
# Tras isolation + ACCOUNT_DELETION_IT=1 + DATABASE_URL=IT (mismo proceso):
npx jest --testPathPattern=account-deletion.integration --runInBand --detectOpenHandles --runTestsByPath src/modules/users/account-deletion.integration.spec.ts
# SIN --forceExit. Timeout largo. Abortar si cuelga tras suite; capturar handles impresos.
# No procesa workers (onModuleInit no corre con new). Objetivo: ver si Prisma/$disconnect deja handles.
'@
  Write-Info 'DETECT_OPEN_HANDLES_PREP=READY'
}

try {
  Write-Info "ps_version=$($PSVersionTable.PSVersion) node=$(node -v)"
  Write-Info "expected_head=$ExpectedHead"

  if ($PrepareDetectOpenHandles -and -not $OfflineSimulation -and -not $ExecuteAudit) {
    Show-DetectOpenHandlesCommand
    exit 0
  }

  if ($OfflineSimulation) {
    Write-Info 'mode=OfflineSimulation'
    if ($ExecuteAudit) { throw 'OfflineSimulation no admite -ExecuteAudit' }
    Clear-SensitiveState

    if ((Invoke-NodeTool @($AuditJs, '--offline')) -ne 0) { throw 'residual --offline FAIL' }

    if ($PrepareDetectOpenHandles) { Show-DetectOpenHandlesCommand }

    $env:DRINKQUEST_TEST_DATABASE_URL = $SyntheticIt
    if ((Invoke-NodeTool @($PreflightJs, '--identity-preview')) -ne 0) { throw 'identity IT FAIL' }
    $env:DRINKQUEST_TEST_DATABASE_URL = $SyntheticProd
    if ((Invoke-NodeTool @($PreflightJs, '--identity-preview')) -eq 0) { throw 'prod debía fallar' }
    Write-Info 'OK rechazo productivo'

    $need = Invoke-PsChildCapture -File (Join-Path $ToolsDir 'fase6-3-7e3-3-run-residual-audit-it.ps1')
    if ($need.Code -eq 0) { throw 'debía exigir flag' }
    if ($need.Out -notmatch 'Falta -ExecuteAudit') { throw 'mensaje ExecuteAudit ausente' }
    Write-Info 'OK gate ExecuteAudit'

    # live sin URL
    Remove-Item Env:DRINKQUEST_TEST_DATABASE_URL -ErrorAction SilentlyContinue
    if ((Invoke-NodeTool @($AuditJs, '--live')) -eq 0) { throw 'live sin URL debía fallar' }
    Write-Info 'OK live sin URL'

    # HEAD
    $g = Join-Path $ToolsDir ('_tmp_e33_head_' + [guid]::NewGuid().ToString('N') + '.mjs')
    "import { assertExpectedHead } from './fase6-3-7e2-2-it-guards.mjs'; assertExpectedHead('0'.repeat(40));" |
      Set-Content $g -Encoding UTF8
    $headBad = $false
    try { if ((Invoke-NodeTool @($g)) -ne 0) { $headBad = $true } }
    finally { Remove-Item $g -Force -ErrorAction SilentlyContinue }
    if (-not $headBad) { throw 'HEAD incorrecto debía fallar' }
    Write-Info 'OK HEAD incorrecto'

    # Manifest path exists
    if (-not (Test-Path -LiteralPath $BackupManifest)) { throw 'MANIFEST ausente' }
    $bytesOk = (Get-Item -LiteralPath (Join-Path (Split-Path $BackupManifest) 'drinkquest_integration_test.pgdump')).Length -eq $ExpectedBytes
    if (-not $bytesOk) { throw 'dump bytes ≠ esperado' }
    Write-Info 'OK respaldo bytes'

    if ($env:DRINKQUEST_IT_WRITE_AUTHORIZED -eq '1') { throw 'WRITE no debe estar activo' }
    Write-Info 'OK sin WRITE (audit RO)'

    Clear-SensitiveState
    if ($env:DRINKQUEST_TEST_DATABASE_URL) { throw 'URL no limpiada' }
    Write-Info 'OK limpieza secretos'
    Write-Info 'OFFLINE_SIMULATION=PASS'
    exit 0
  }

  if (-not $ExecuteAudit) {
    throw 'Falta -ExecuteAudit. No se conectará a PostgreSQL ni se ejecutará auditoría residual.'
  }

  Import-ItUrlFromClipboard
  Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
  Remove-Item Env:DRINKQUEST_IT_WRITE_AUTHORIZED -ErrorAction SilentlyContinue
  Remove-Item Env:DRINKQUEST_IT_DESTRUCTIVE_TEST_AUTHORIZED -ErrorAction SilentlyContinue

  if ((Invoke-NodeTool @($PreflightJs, '--identity-preview')) -ne 0) {
    throw 'identity-preview FAIL'
  }
  if ((Invoke-NodeTool @($AuditJs, '--offline')) -ne 0) {
    throw 'precheck offline FAIL'
  }
  Write-Info 'live residual READ ONLY…'
  if ((Invoke-NodeTool @($AuditJs, '--live')) -ne 0) {
    throw 'residual live FAIL'
  }
  Write-Info 'RUN_RESIDUAL_AUDIT=PASS'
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
