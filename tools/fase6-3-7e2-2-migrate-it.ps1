#Requires -Version 5.1
<#
.SYNOPSIS
  Runner protegido prisma migrate deploy exclusivo IT (FCM + lifecycle).

.DESCRIPTION
  Default: solo prechecks offline/sesión (NO migrate).
  -ExecuteMigrate exige:
    DRINKQUEST_IT_WRITE_AUTHORIZED=1
    DRINKQUEST_TEST_DATABASE_URL (IT)
    MANIFEST.json de respaldo verificado (--BackupManifest)
    preflight inmediato (--RunPreflight)
    HEAD ce78b79…
    exactamente 2 pendientes esperadas

  Datasource: solo URL IT en proceso del hijo Node/Prisma; limpia DATABASE_URL/.env fallback.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e2-2-migrate-it.ps1
#>
param(
  [switch]$ExecuteMigrate,
  [switch]$RunPreflight,
  [string]$BackupManifest,
  [string]$ExpectedHead = 'ce78b797970aedd85980c1366f9e29a11d094631'
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$ToolsDir = $PSScriptRoot
$RepoRoot = Split-Path -Parent $ToolsDir
Set-Location -LiteralPath $RepoRoot

function Write-Info([string]$Msg) { Write-Host "[e2.2-migrate] $Msg" }
function Clear-CredEnv {
  Remove-Item Env:DRINKQUEST_TEST_DATABASE_URL -ErrorAction SilentlyContinue
  Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
  Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
}

function Invoke-NodeTool([string[]]$NodeArgs) {
  $prevEa = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $lines = & node @NodeArgs 2>&1
    $code = [int]$LASTEXITCODE
  }
  finally {
    $ErrorActionPreference = $prevEa
  }
  foreach ($line in @($lines)) { Write-Host ([string]$line) }
  return $code
}

try {
  Write-Info 'mode=precheck'
  Write-Info "expected_head=$ExpectedHead"

  $preFile = Join-Path $ToolsDir ('_tmp_e22_migrate_pre_' + [guid]::NewGuid().ToString('N') + '.mjs')
  $preSrc = @'
import { assertExpectedHead, assertPendingMigrationFilesPresent, assertNoMigrationDriftVsHead, analyzePendingMigrationSql } from './fase6-3-7e2-2-it-guards.mjs';
assertExpectedHead();
assertPendingMigrationFilesPresent();
assertNoMigrationDriftVsHead();
const a = analyzePendingMigrationSql();
if (a.some((x) => x.destructive || x.hasUncommentedInsert)) process.exit(3);
console.log('[e2.2-migrate] SQL_ANALYSIS=PASS pending=' + a.length);
'@
  try {
    Set-Content -LiteralPath $preFile -Value $preSrc -Encoding UTF8
    $headCode = Invoke-NodeTool @($preFile)
    if ($headCode -ne 0) { throw "guards HEAD/SQL FAIL exit=$headCode" }
  }
  finally {
    Remove-Item -LiteralPath $preFile -Force -ErrorAction SilentlyContinue
  }

  if ($BackupManifest) {
    if (-not (Test-Path -LiteralPath $BackupManifest)) { throw "BackupManifest ausente: $BackupManifest" }
    $man = Get-Content -LiteralPath $BackupManifest -Raw -Encoding UTF8 | ConvertFrom-Json
    if (-not $man.ok -or -not $man.sha256 -or $man.bytes -lt 64) {
      throw 'BackupManifest inválido (ok/sha256/bytes)'
    }
    Write-Info "backup_manifest_ok sha=$($man.sha256.Substring(0,12)) bytes=$($man.bytes)"
  }
  else {
    Write-Info 'backup_manifest=NOT_PROVIDED (obligatorio para -ExecuteMigrate)'
  }

  if ($RunPreflight) {
    if (-not $env:DRINKQUEST_TEST_DATABASE_URL) { throw 'RunPreflight requiere DRINKQUEST_TEST_DATABASE_URL' }
    Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
    $pf = Invoke-NodeTool @((Join-Path $ToolsDir 'fase6-3-7e2-1-postgresql-it-preflight.mjs'))
    if ($pf -ne 0) { throw "preflight FAIL exit=$pf" }
  }

  if (-not $ExecuteMigrate) {
    Write-Info 'PRECHECK_ONLY=PASS (no migrate deploy)'
    Write-Info 'Backfill lifecycle: SEPARADO — no forma parte de este runner.'
    exit 0
  }

  if ($env:DRINKQUEST_IT_WRITE_AUTHORIZED -ne '1') {
    throw 'ExecuteMigrate requiere DRINKQUEST_IT_WRITE_AUTHORIZED=1'
  }
  if ($env:DRINKQUEST_IT_BACKUP_AUTHORIZED -eq '1' -and $env:DRINKQUEST_IT_WRITE_AUTHORIZED -ne '1') {
    throw 'DRINKQUEST_IT_BACKUP_AUTHORIZED no autoriza migrate'
  }
  Write-Info 'auth=WRITE (migrate); backup auth no sustituye write'
  if (-not $BackupManifest) { throw 'ExecuteMigrate requiere -BackupManifest <MANIFEST.json verificado>' }
  if (-not $env:DRINKQUEST_TEST_DATABASE_URL) { throw 'Falta DRINKQUEST_TEST_DATABASE_URL' }

  # Identidad + pending count via node script file in tools (no TEMP imports)
  $gateFile = Join-Path $ToolsDir ('_tmp_e22_migrate_gate_' + [guid]::NewGuid().ToString('N') + '.mjs')
  $gateSrc = @'
import { evaluateItUrlFromEnv, EXPECTED_PENDING, EXPECTED_HEAD, getGitHead, assertWriteAuthorized, clearCredentialEnv } from './fase6-3-7e2-2-it-guards.mjs';
assertWriteAuthorized();
if (getGitHead() !== EXPECTED_HEAD) { console.error('HEAD mismatch'); process.exit(2); }
const id = evaluateItUrlFromEnv();
if (!id.ok) { console.error(id.error); process.exit(2); }
console.log('[e2.2-migrate] identity_ok=1 pending_expected=' + EXPECTED_PENDING.join(','));
'@
  try {
    Set-Content -LiteralPath $gateFile -Value $gateSrc -Encoding UTF8
    $g = Invoke-NodeTool @($gateFile)
    if ($g -ne 0) { throw "migrate gate FAIL exit=$g" }

    # Prisma CLI: datasource explícito solo IT; sin heredar DATABASE_URL previa
    Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
    $env:DATABASE_URL = $env:DRINKQUEST_TEST_DATABASE_URL
    Write-Info 'prisma migrate deploy (IT)…'
    & npx prisma migrate deploy --schema=prisma/schema.prisma
    if ($LASTEXITCODE -ne 0) { throw "migrate deploy exit=$LASTEXITCODE" }
    Write-Info 'MIGRATE_DEPLOY=PASS'
    Write-Info 'NEXT=postvalidate-it + backfill lifecycle (fase separada)'
  }
  finally {
    if (Test-Path -LiteralPath $gateFile) { Remove-Item -LiteralPath $gateFile -Force -ErrorAction SilentlyContinue }
    Clear-CredEnv
  }
}
catch {
  Clear-CredEnv
  throw
}
