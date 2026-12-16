#Requires -Version 5.1
<#
.SYNOPSIS
  E.9.6 — Migración controlada IT (perfil E9) + postvalidate 62 aplicadas.

.DESCRIPTION
  - Preflight perfil E9 (baseline 60 + pending e93/e94).
  - migrate deploy una vez con WRITE_AUTHORIZED.
  - Postvalidate perfil E9 (applied=62, pending=0, structural commercial).
  - Preflight E9_POST opcional (62 / 0 pendientes).
  - No backfill. No restore. No toca IT-02 deploy.
  - HEAD debe coincidir con DRINKQUEST_IT_EXPECTED_HEAD (SHA autorizado E.9.6).

.EXAMPLE
  # Offline (sin migrate real):
  $env:DRINKQUEST_IT_EXPECTED_HEAD = (git rev-parse HEAD)
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e9-6-run-migrate-it.ps1 -OfflineSimulation

.EXAMPLE
  # Real: URL IT en portapapeles + WRITE_AUTHORIZED=1
  $env:DRINKQUEST_IT_WRITE_AUTHORIZED = '1'
  $env:DRINKQUEST_IT_EXPECTED_HEAD = '<sha_autorizado_40hex>'
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e9-6-run-migrate-it.ps1 -ExecuteMigration
#>
param(
  [switch]$ExecuteMigration,
  [switch]$OfflineSimulation,
  [switch]$KeepClipboard,
  [string]$BackupManifest = 'C:\Users\Beto\Documents\vesper\backups\fase6-3-7e9-6-pg-it-20261216-124627\MANIFEST.json',
  [string]$ExpectedSha256 = '1fe0ab99ada181e823056b02bc7ee03e48035572115bfae7443cf3dde1652cba',
  [int]$ExpectedBytes = 261952,
  [string]$ExpectedHead = ''
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$ToolsDir = $PSScriptRoot
$RepoRoot = Split-Path -Parent $ToolsDir
$PreflightJs = Join-Path $ToolsDir 'fase6-3-7e2-1-postgresql-it-preflight.mjs'
$PostJs = Join-Path $ToolsDir 'fase6-3-7e2-2-postvalidate-it.mjs'
$RevalidateJs = Join-Path $ToolsDir 'fase6-3-7e9-6-revalidate-backup.mjs'
$GuardsJs = Join-Path $ToolsDir 'fase6-3-7e2-2-it-guards.mjs'

$PinnedHost = 'dpg-dc70vra9lscs73br5j0g-a.ohio-postgres.render.com'
$PinnedDb = 'drinkquest_integration_test'
$PinnedUser = 'drinkquest_test_v2'
$SyntheticIt =
  "postgresql://${PinnedUser}:synthetic-not-a-secret@${PinnedHost}:5432/${PinnedDb}?sslmode=require"

Set-Location -LiteralPath $RepoRoot

function Write-Info([string]$Msg) { Write-Host "[e9.6-run-migrate] $Msg" }

function Clear-SensitiveState {
  Remove-Item Env:DRINKQUEST_TEST_DATABASE_URL -ErrorAction SilentlyContinue
  Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
  Remove-Item Env:DRINKQUEST_IT_BACKUP_AUTHORIZED -ErrorAction SilentlyContinue
  Remove-Item Env:DRINKQUEST_IT_WRITE_AUTHORIZED -ErrorAction SilentlyContinue
  Remove-Item Env:DRINKQUEST_IT_PREFLIGHT_PROFILE -ErrorAction SilentlyContinue
  Remove-Item Env:DRINKQUEST_IT_MIGRATE_PROFILE -ErrorAction SilentlyContinue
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
  } finally { $ErrorActionPreference = $prevEa }
  foreach ($line in @($lines)) { Write-Host ([string]$line) }
  return $code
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

function Set-E9Profiles {
  $env:DRINKQUEST_IT_MIGRATE_PROFILE = 'E9'
  $env:DRINKQUEST_IT_PREFLIGHT_PROFILE = 'E9'
  if (-not [string]::IsNullOrWhiteSpace($ExpectedHead)) {
    $env:DRINKQUEST_IT_EXPECTED_HEAD = $ExpectedHead.Trim().ToLowerInvariant()
  } elseif ([string]::IsNullOrWhiteSpace($env:DRINKQUEST_IT_EXPECTED_HEAD)) {
    if ($OfflineSimulation) {
      $env:DRINKQUEST_IT_EXPECTED_HEAD = (git rev-parse HEAD).Trim().ToLowerInvariant()
    } else {
      throw 'Falta -ExpectedHead o DRINKQUEST_IT_EXPECTED_HEAD (SHA autorizado 40 hex)'
    }
  }
  Write-Info "migrate_profile=E9 expected_head=$($env:DRINKQUEST_IT_EXPECTED_HEAD)"
}
function Assert-E9HeadAndSql {
  $gate = Join-Path $ToolsDir ('_tmp_e96_mig_gate_' + [guid]::NewGuid().ToString('N') + '.mjs')
  @'
import {
  analyzePendingMigrationSql,
  assertExpectedHead,
  assertNoMigrationDriftVsHead,
  assertPendingMigrationFilesPresent,
  resolveMigrateProfile,
  getGitHead,
} from './fase6-3-7e2-2-it-guards.mjs';
const profile = resolveMigrateProfile();
if (profile.id !== 'E9') { console.error('profile_must_be_E9'); process.exit(2); }
assertExpectedHead(getGitHead());
assertPendingMigrationFilesPresent();
assertNoMigrationDriftVsHead();
const a = analyzePendingMigrationSql();
if (a.length !== 2) process.exit(5);
if (a.some((x) => x.destructive || x.hasUncommentedInsert)) process.exit(6);
if (a.some((x) => !x.expandOnlyLikely)) process.exit(7);
console.log('[e9.6-run-migrate] HEAD_SQL_GATE=PASS pending=' + profile.expectedPending.join(','));
console.log('[e9.6-run-migrate] expand_only=PASS it02_compat=expand_only');
'@ | Set-Content -LiteralPath $gate -Encoding UTF8
  try {
    $c = Invoke-NodeTool @($gate)
    if ($c -ne 0) { throw "HEAD/SQL gate FAIL exit=$c" }
  } finally {
    Remove-Item $gate -Force -ErrorAction SilentlyContinue
  }
}

try {
  Write-Info "ps_version=$($PSVersionTable.PSVersion)"
  Write-Info "backup_manifest=$BackupManifest"
  Write-Info 'it02_deploy=0 shared_db_expand_only=1'

  if ($OfflineSimulation) {
    if ($ExecuteMigration) { throw 'OfflineSimulation no admite -ExecuteMigration' }
    Set-E9Profiles
    if ((Invoke-NodeTool @($RevalidateJs, '--manifest', $BackupManifest, '--sha256', $ExpectedSha256, '--bytes', "$ExpectedBytes")) -ne 0) {
      throw 'revalidate backup FAIL'
    }
    Assert-E9HeadAndSql
    if ((Invoke-NodeTool @($PreflightJs, '--profile-offline-test')) -ne 0) {
      throw 'profile-offline-test FAIL'
    }
    $env:DRINKQUEST_IT_MIGRATE_PROFILE = 'E9'
    if ((Invoke-NodeTool @($PostJs, '--offline-guards')) -ne 0) {
      throw 'postvalidate offline FAIL'
    }
    $env:DRINKQUEST_TEST_DATABASE_URL = $SyntheticIt
    if ((Invoke-NodeTool @($PreflightJs, '--identity-preview')) -ne 0) {
      throw 'identity FAIL'
    }
    Write-Info 'OFFLINE_E9_6_MIGRATE=PASS'
    exit 0
  }

  if (-not $ExecuteMigration) {
    throw 'Falta -ExecuteMigration. No se ejecutará migrate deploy.'
  }
  if ($env:DRINKQUEST_IT_BACKUP_AUTHORIZED -eq '1' -and $env:DRINKQUEST_IT_WRITE_AUTHORIZED -ne '1') {
    throw 'BACKUP_AUTHORIZED no autoriza migrate.'
  }
  if ($env:DRINKQUEST_IT_WRITE_AUTHORIZED -ne '1') {
    throw 'ExecuteMigration requiere DRINKQUEST_IT_WRITE_AUTHORIZED=1'
  }

  Set-E9Profiles
  if ((Invoke-NodeTool @($RevalidateJs, '--manifest', $BackupManifest, '--sha256', $ExpectedSha256, '--bytes', "$ExpectedBytes")) -ne 0) {
    throw 'revalidate backup FAIL — abortado'
  }
  Assert-E9HeadAndSql
  Import-ItUrlFromClipboard
  Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue

  $env:DRINKQUEST_IT_PREFLIGHT_PROFILE = 'E9'
  if ((Invoke-NodeTool @($PreflightJs, '--identity-preview')) -ne 0) {
    throw 'identity-preview FAIL'
  }
  if ((Invoke-NodeTool @($PreflightJs, '--profile=E9')) -ne 0) {
    throw 'preflight E9 FAIL — abortado antes de migrate'
  }

  Remove-Item Env:DRINKQUEST_IT_BACKUP_AUTHORIZED -ErrorAction SilentlyContinue
  $env:DATABASE_URL = $env:DRINKQUEST_TEST_DATABASE_URL
  Write-Info 'prisma migrate deploy (IT; e93+e94; sin resolve/reset)…'
  & npx prisma migrate deploy --schema=prisma/schema.prisma
  if ($LASTEXITCODE -ne 0) {
    throw "migrate deploy FAIL exit=$LASTEXITCODE — conservar evidencia; NO resolve automático"
  }
  Write-Info 'MIGRATE_DEPLOY=PASS'
  Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue

  $env:DRINKQUEST_IT_MIGRATE_PROFILE = 'E9'
  if ((Invoke-NodeTool @($PostJs)) -ne 0) {
    throw 'postvalidate E9 FAIL tras migrate'
  }

  $env:DRINKQUEST_IT_PREFLIGHT_PROFILE = 'E9_POST'
  if ((Invoke-NodeTool @($PreflightJs, '--profile=E9_POST')) -ne 0) {
    throw 'preflight E9_POST FAIL (esperado 62 aplicadas / 0 pendientes)'
  }

  Write-Info 'RUN_MIGRATE_E9=PASS'
  Write-Info 'applied_expected=62 pending_expected=0 failed_expected=0'
  Write-Info 'it02_unchanged_code_sha=keep_prior expand_only_ok=1'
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
