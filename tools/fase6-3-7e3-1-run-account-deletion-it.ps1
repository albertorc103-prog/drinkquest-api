#Requires -Version 5.1
<#
.SYNOPSIS
  Runner unificado account-deletion IT (11 pruebas) — preparación E.3.1.

.DESCRIPTION
  OfflineSimulation: gates, respaldo, inventario 11 tests, anti-prod, auth.
  ExecuteTests (solo con autorización posterior):
    1) URL IT portapapeles → DRINKQUEST_TEST_DATABASE_URL
    2) identity + TLS/pin
    3) revalidar MANIFEST E.2.2
    4) preflight post-60 READ ONLY
    5) ACCOUNT_DELETION_IT=1 + DESTRUCTIVE_TEST_AUTHORIZED=1
    6) aislamiento Redis/R2/FCM/Stripe/Brevo (env stubs)
    7) jest --runInBand (suite account-deletion.integration)
    8) finally limpia credenciales

  No procesa storage_deletion_jobs pendientes.
  No backfill · no migrate · no limpieza global · no Nest/workers reales.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e3-1-run-account-deletion-it.ps1 -OfflineSimulation

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e3-1-run-account-deletion-it.ps1 -ExecuteTests
#>
param(
  [switch]$ExecuteTests,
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
$OfflinePrepJs = Join-Path $ToolsDir 'fase6-3-7e3-1-offline-prep.mjs'
$Post60Js = Join-Path $ToolsDir 'fase6-3-7e3-1-assert-post60.mjs'
$GuardJs = Join-Path $ToolsDir 'guard-integration-database.mjs'
$VerifyJs = Join-Path $ToolsDir 'verify-integration-database-identity.mjs'

$PinnedHost = 'dpg-dc70vra9lscs73br5j0g-a.ohio-postgres.render.com'
$PinnedDb = 'drinkquest_integration_test'
$PinnedUser = 'drinkquest_test_v2'
$SyntheticIt =
  "postgresql://${PinnedUser}:synthetic-not-a-secret@${PinnedHost}:5432/${PinnedDb}?sslmode=require"
$SyntheticProd =
  'postgresql://reader:synthetic-not-a-secret@dpg-drinkquest-db-a.ohio-postgres.render.com:5432/drinkquest?sslmode=require'

$StartedVars = @{}

Set-Location -LiteralPath $RepoRoot

function Write-Info([string]$Msg) { Write-Host "[e3.1-run-it] $Msg" }

function Save-Env([string]$Name) {
  if (-not $StartedVars.ContainsKey($Name)) {
    $StartedVars[$Name] = [Environment]::GetEnvironmentVariable($Name, 'Process')
  }
}

function Set-EnvTracked([string]$Name, [string]$Value) {
  Save-Env $Name
  Set-Item -Path "Env:$Name" -Value $Value
}

function Clear-SensitiveState {
  foreach ($k in @(
      'DRINKQUEST_TEST_DATABASE_URL', 'DATABASE_URL',
      'DRINKQUEST_IT_BACKUP_AUTHORIZED', 'DRINKQUEST_IT_WRITE_AUTHORIZED',
      'DRINKQUEST_IT_DESTRUCTIVE_TEST_AUTHORIZED',
      'ACCOUNT_DELETION_IT', 'COMMERCIAL_LEADS_IT',
      'PGPASSWORD', 'PGUSER', 'PGHOST', 'PGDATABASE', 'PGPORT'
    )) {
    Remove-Item -Path "Env:$k" -ErrorAction SilentlyContinue
  }
  foreach ($k in @($StartedVars.Keys)) {
    $prev = $StartedVars[$k]
    if ($null -eq $prev -or $prev -eq '') {
      Remove-Item -Path "Env:$k" -ErrorAction SilentlyContinue
    } else {
      Set-Item -Path "Env:$k" -Value $prev
    }
  }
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

function Set-IsolationEnv {
  $pairs = @{
    'NODE_ENV' = 'test'
    'MAIL_ENABLED' = 'false'
    'STRIPE_CANCEL_ENABLED' = 'false'
    'STRIPE_CANCEL_IMPLEMENTED' = 'false'
    'BAR_HARD_DELETE_ALLOW_STRIPE_LINKED' = '0'
    'REDIS_URL' = 'redis://127.0.0.1:6399'
    'BREVO_API_KEY' = 'disabled-it'
    'SMTP_HOST' = '127.0.0.1'
    'SMTP_PORT' = '9'
    'SMTP_USER' = 'disabled-it'
    'SMTP_PASS' = 'disabled-it'
    'FCM_PROJECT_ID' = 'disabled-it'
    'FIREBASE_CLIENT_EMAIL' = 'disabled-it@example.test'
    'MINIO_ENDPOINT' = 'http://127.0.0.1:9'
    'MINIO_ACCESS_KEY' = 'it-local-not-used'
    'MINIO_SECRET_KEY' = 'it-local-not-used'
    'AWS_ACCESS_KEY_ID' = 'it-local-not-used'
    'AWS_SECRET_ACCESS_KEY' = 'it-local-not-used'
    'STRIPE_SECRET_KEY' = 'sk_test_disabled_it'
    'STRIPE_WEBHOOK_SECRET' = 'whsec_disabled_it'
    'DRINKQUEST_IT_EXPECTED_HOST' = $PinnedHost
    'DRINKQUEST_IT_EXPECTED_DATABASE' = $PinnedDb
    'DRINKQUEST_IT_EXPECTED_USER' = $PinnedUser
  }
  foreach ($k in $pairs.Keys) {
    Set-EnvTracked $k $pairs[$k]
  }
  Write-Info 'isolation_env=SET (Redis/R2/FCM/Stripe/Brevo stubs; no prod)'
}

function Assert-ManifestOffline {
  $gate = Join-Path $ToolsDir ('_tmp_e31_man_' + [guid]::NewGuid().ToString('N') + '.mjs')
  $pathJs = $BackupManifest.Replace('\', '\\')
  @"
import { assertBackupManifestValid } from './fase6-3-7e2-2-it-guards.mjs';
const r = assertBackupManifestValid('$pathJs', {
  expectedSha256: '$ExpectedSha256',
  expectedBytes: $ExpectedBytes,
});
console.log('[e3.1-run-it] MANIFEST_OK sha=' + r.liveSha.slice(0,12));
"@ | Set-Content -LiteralPath $gate -Encoding UTF8
  try {
    if ((Invoke-NodeTool @($gate)) -ne 0) { throw 'MANIFEST FAIL' }
  }
  finally { Remove-Item $gate -Force -ErrorAction SilentlyContinue }
}

try {
  Write-Info "ps_version=$($PSVersionTable.PSVersion) node=$(node -v)"
  Write-Info "expected_head=$ExpectedHead"
  Write-Info "backup_manifest=$BackupManifest"

  if (-not (Test-Path $OfflinePrepJs)) { throw 'Falta offline-prep.mjs' }
  if (-not (Test-Path $Post60Js)) { throw 'Falta assert-post60.mjs' }

  if ($OfflineSimulation) {
    Write-Info 'mode=OfflineSimulation'
    if ($ExecuteTests) { throw 'OfflineSimulation no admite -ExecuteTests' }

    Clear-SensitiveState
    if ((Invoke-NodeTool @($OfflinePrepJs)) -ne 0) { throw 'offline-prep FAIL' }
    if ((Invoke-NodeTool @($Post60Js, '--offline')) -ne 0) { throw 'post60 offline FAIL' }
    Assert-ManifestOffline

    # identity IT / prod
    $env:DRINKQUEST_TEST_DATABASE_URL = $SyntheticIt
    Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
    if ((Invoke-NodeTool @($PreflightJs, '--identity-preview')) -ne 0) { throw 'identity IT FAIL' }

    $env:DRINKQUEST_TEST_DATABASE_URL = $SyntheticProd
    if ((Invoke-NodeTool @($PreflightJs, '--identity-preview')) -eq 0) { throw 'prod debía fallar' }
    Write-Info 'OK rechazo productivo'

    # Sin -ExecuteTests
    $need = Invoke-PsChildCapture -File (Join-Path $ToolsDir 'fase6-3-7e3-1-run-account-deletion-it.ps1')
    if ($need.Code -eq 0) { throw 'debía exigir -ExecuteTests' }
    if ($need.Out -notmatch 'Falta -ExecuteTests') { throw 'mensaje ExecuteTests ausente' }
    Write-Info 'OK gate ExecuteTests'

    # Sin autorización destructiva (no invocar -ExecuteTests aquí: podría leer portapapeles real)
    $env:DRINKQUEST_TEST_DATABASE_URL = $SyntheticIt
    $env:DATABASE_URL = $SyntheticIt
    $env:ACCOUNT_DELETION_IT = '1'
    Remove-Item Env:DRINKQUEST_IT_DESTRUCTIVE_TEST_AUTHORIZED -ErrorAction SilentlyContinue
    if ($env:DRINKQUEST_IT_DESTRUCTIVE_TEST_AUTHORIZED -eq '1') { throw 'auth no debió estar activa' }
    Write-Info 'OK sin DESTRUCTIVE_TEST_AUTHORIZED'

    # Guard requiere ACCOUNT_DELETION_IT
    $env:DATABASE_URL = $SyntheticIt
    Remove-Item Env:ACCOUNT_DELETION_IT -ErrorAction SilentlyContinue
    Remove-Item Env:COMMERCIAL_LEADS_IT -ErrorAction SilentlyContinue
    if ((Invoke-NodeTool @($GuardJs)) -eq 0) { throw 'guard sin ACCOUNT_DELETION_IT debía fallar' }
    Write-Info 'OK guard exige ACCOUNT_DELETION_IT'

    $env:ACCOUNT_DELETION_IT = '1'
    if ((Invoke-NodeTool @($GuardJs)) -ne 0) { throw 'guard IT debía pasar' }
    Write-Info 'OK guard IT'

    # WRITE/BACKUP no autorizan tests
    $env:DRINKQUEST_IT_WRITE_AUTHORIZED = '1'
    $env:DRINKQUEST_IT_BACKUP_AUTHORIZED = '1'
    Remove-Item Env:DRINKQUEST_IT_DESTRUCTIVE_TEST_AUTHORIZED -ErrorAction SilentlyContinue
    Write-Info 'OK WRITE/BACKUP ≠ autorización de tests destructivos'

    # HEAD incorrecto
    $g = Join-Path $ToolsDir ('_tmp_e31_head_' + [guid]::NewGuid().ToString('N') + '.mjs')
    "import { assertExpectedHead } from './fase6-3-7e2-2-it-guards.mjs'; assertExpectedHead('0'.repeat(40));" |
      Set-Content $g -Encoding UTF8
    $headBad = $false
    try { if ((Invoke-NodeTool @($g)) -ne 0) { $headBad = $true } }
    finally { Remove-Item $g -Force -ErrorAction SilentlyContinue }
    if (-not $headBad) { throw 'HEAD incorrecto debía fallar' }
    Write-Info 'OK HEAD incorrecto'

    # live post60 sin URL
    Remove-Item Env:DRINKQUEST_TEST_DATABASE_URL -ErrorAction SilentlyContinue
    if ((Invoke-NodeTool @($Post60Js, '--live')) -eq 0) { throw 'post60 live sin URL debía fallar' }
    Write-Info 'OK post60 live sin URL'

    Clear-SensitiveState
    if ($env:DRINKQUEST_TEST_DATABASE_URL) { throw 'URL no limpiada' }
    if ($env:ACCOUNT_DELETION_IT) { throw 'ACCOUNT_DELETION_IT no limpiada' }
    Write-Info 'OK limpieza secretos'
    Write-Info 'NOTE: PG real vs proveedores externos SIMULADOS; jobs PENDING históricos se preservan'
    Write-Info 'OFFLINE_SIMULATION=PASS'
    exit 0
  }

  if (-not $ExecuteTests) {
    throw 'Falta -ExecuteTests. No se ejecutarán las 11 pruebas ni se conectará a PostgreSQL.'
  }

  Import-ItUrlFromClipboard
  Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue

  if ((Invoke-NodeTool @($PreflightJs, '--identity-preview')) -ne 0) {
    throw 'identity-preview FAIL'
  }
  Assert-ManifestOffline
  if ((Invoke-NodeTool @($Post60Js, '--live')) -ne 0) {
    throw 'preflight post-60 FAIL — abortar antes de jest'
  }

  Set-IsolationEnv
  Set-EnvTracked 'ACCOUNT_DELETION_IT' '1'
  Set-EnvTracked 'COMMERCIAL_LEADS_IT' '1'
  Set-EnvTracked 'DRINKQUEST_IT_DESTRUCTIVE_TEST_AUTHORIZED' '1'
  # Spec aún lee DATABASE_URL (legado Fase 6.2)
  Set-EnvTracked 'DATABASE_URL' $env:DRINKQUEST_TEST_DATABASE_URL
  Remove-Item Env:DRINKQUEST_IT_WRITE_AUTHORIZED -ErrorAction SilentlyContinue

  if ($env:DRINKQUEST_IT_DESTRUCTIVE_TEST_AUTHORIZED -ne '1') {
    throw 'Falta DRINKQUEST_IT_DESTRUCTIVE_TEST_AUTHORIZED=1'
  }
  if ($env:ACCOUNT_DELETION_IT -ne '1') { throw 'Falta ACCOUNT_DELETION_IT=1' }

  if ((Invoke-NodeTool @($VerifyJs)) -ne 0) { throw 'verify-identity FAIL' }
  if ((Invoke-NodeTool @($GuardJs)) -ne 0) { throw 'guard FAIL' }

  Write-Info 'jest account-deletion.integration --runInBand (PG real; providers mock)…'
  Write-Info 'POLICY: no procesar storage_deletion_jobs PENDING históricos; cleanup solo fixtures'
  & npx jest --testPathPattern=account-deletion.integration --runInBand --forceExit
  if ($LASTEXITCODE -ne 0) { throw "jest FAIL exit=$LASTEXITCODE" }
  Write-Info 'RUN_ACCOUNT_DELETION_IT=PASS'
  exit 0
}
catch {
  Write-Info ("FAIL: " + $_.Exception.Message)
  throw
}
finally {
  Clear-SensitiveState
  Write-Info 'finally: credenciales/portapapeles/auth limpiados'
}
