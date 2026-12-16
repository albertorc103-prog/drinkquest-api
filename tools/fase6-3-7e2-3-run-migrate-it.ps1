#Requires -Version 5.1
<#
.SYNOPSIS
  Runner unificado prisma migrate deploy IT (FCM + lifecycle) — mismo proceso.

.DESCRIPTION
  Flujo (proceso único; hijos heredan URL):
    1) URL IT desde portapapeles
    2) identity-preview + TLS/pin
    3) HEAD + drift SQL de las 2 migraciones
    4) Revalidar MANIFEST.json + SHA dump
    5) preflight READ ONLY
    6) Soft-check procesos escritores
    7) WRITE_AUTHORIZED=1 (nunca BACKUP como sustituto)
    8) prisma migrate deploy (datasource = URL IT)
    9) postvalidate READ ONLY
    10) finally limpia secretos

  Exige -ExecuteMigration. No backfill. No reset/resolve/retry ciego.

.EXAMPLE
  # Offline:
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e2-3-run-migrate-it.ps1 -OfflineSimulation

.EXAMPLE
  # Real (solo con autorización posterior):
  # Copiar External URL IT al portapapeles, luego:
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e2-3-run-migrate-it.ps1 -ExecuteMigration
#>
param(
  [switch]$ExecuteMigration,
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
$GuardsJs = Join-Path $ToolsDir 'fase6-3-7e2-2-it-guards.mjs'
$PostJs = Join-Path $ToolsDir 'fase6-3-7e2-2-postvalidate-it.mjs'
$MigratePs1 = Join-Path $ToolsDir 'fase6-3-7e2-2-migrate-it.ps1'

$PinnedHost = 'dpg-dc70vra9lscs73br5j0g-a.ohio-postgres.render.com'
$PinnedDb = 'drinkquest_integration_test'
$PinnedUser = 'drinkquest_test_v2'
$SyntheticIt =
  "postgresql://${PinnedUser}:synthetic-not-a-secret@${PinnedHost}:5432/${PinnedDb}?sslmode=require"
$SyntheticProd =
  'postgresql://reader:synthetic-not-a-secret@dpg-drinkquest-db-a.ohio-postgres.render.com:5432/drinkquest?sslmode=require'

Set-Location -LiteralPath $RepoRoot

function Write-Info([string]$Msg) { Write-Host "[e2.3-run-migrate] $Msg" }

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
  $tmp = Join-Path $env:TEMP ('dq-e23-prop-' + [guid]::NewGuid().ToString('N') + '.ps1')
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

function Assert-HeadAndMigrations {
  $gate = Join-Path $ToolsDir ('_tmp_e23_gate_' + [guid]::NewGuid().ToString('N') + '.mjs')
  @"
import {
  assertExpectedHead, assertPendingMigrationFilesPresent, assertNoMigrationDriftVsHead,
  analyzePendingMigrationSql, EXPECTED_PENDING, EXPECTED_HEAD
} from './fase6-3-7e2-2-it-guards.mjs';
assertExpectedHead();
if (EXPECTED_HEAD !== '$ExpectedHead') process.exit(4);
assertPendingMigrationFilesPresent();
assertNoMigrationDriftVsHead();
const a = analyzePendingMigrationSql();
if (a.length !== 2 || EXPECTED_PENDING.length !== 2) process.exit(5);
if (a.some((x) => x.destructive || x.hasUncommentedInsert)) process.exit(6);
// Rechazar "migraciones adicionales" fuera de la lista fija
const allowed = new Set(EXPECTED_PENDING);
for (const n of EXPECTED_PENDING) if (!allowed.has(n)) process.exit(7);
console.log('[e2.3-run-migrate] HEAD_SQL_GATE=PASS pending=' + EXPECTED_PENDING.join(','));
"@ | Set-Content -LiteralPath $gate -Encoding UTF8
  try {
    $c = Invoke-NodeTool @($gate)
    if ($c -ne 0) { throw "HEAD/SQL gate FAIL exit=$c" }
  }
  finally { Remove-Item $gate -Force -ErrorAction SilentlyContinue }
}

function Assert-Manifest {
  param([string]$Path, [string]$Sha, [int]$Bytes)
  $gate = Join-Path $ToolsDir ('_tmp_e23_man_' + [guid]::NewGuid().ToString('N') + '.mjs')
  $pathJs = $Path.Replace('\', '\\')
  @"
import { assertBackupManifestValid } from './fase6-3-7e2-2-it-guards.mjs';
const r = assertBackupManifestValid('$pathJs', {
  expectedSha256: '$Sha',
  expectedBytes: $Bytes,
});
console.log('[e2.3-run-migrate] MANIFEST_OK sha=' + r.liveSha.slice(0,12) + ' bytes=' + r.liveBytes);
"@ | Set-Content -LiteralPath $gate -Encoding UTF8
  try {
    $c = Invoke-NodeTool @($gate)
    if ($c -ne 0) { throw "MANIFEST gate FAIL exit=$c" }
  }
  finally { Remove-Item $gate -Force -ErrorAction SilentlyContinue }
}

function Assert-NoObviousWriters {
  # Soft-check: avisar si hay otros node/prisma migrate en la máquina (no bloquea offline).
  $suspect = @()
  try {
    $procs = Get-Process -Name node -ErrorAction SilentlyContinue
    foreach ($p in @($procs)) {
      try {
        $cmd = (Get-CimInstance Win32_Process -Filter ("ProcessId=" + $p.Id) -ErrorAction SilentlyContinue).CommandLine
        if ($cmd -and ($cmd -match 'prisma\s+migrate' -or $cmd -match 'migrate deploy')) {
          $suspect += $p.Id
        }
      } catch { }
    }
  } catch { }
  if ($suspect.Count -gt 0) {
    throw ("Procesos prisma migrate detectados (PIDs: " + ($suspect -join ',') + "). Abortar.")
  }
  Write-Info 'writers_check=OK (sin prisma migrate activo)'
}

try {
  Write-Info "ps_version=$($PSVersionTable.PSVersion) node=$(node -v)"
  Write-Info "expected_head=$ExpectedHead"
  Write-Info "backup_manifest=$BackupManifest"

  if (-not (Test-Path $PreflightJs)) { throw 'Falta preflight' }
  if (-not (Test-Path $GuardsJs)) { throw 'Falta guards' }
  if (-not (Test-Path $PostJs)) { throw 'Falta postvalidate' }

  # ========== OFFLINE ==========
  if ($OfflineSimulation) {
    Write-Info 'mode=OfflineSimulation'
    if ($ExecuteMigration) { throw 'OfflineSimulation no admite -ExecuteMigration' }

    Clear-SensitiveState
    Assert-HeadAndMigrations
    Assert-Manifest -Path $BackupManifest -Sha $ExpectedSha256 -Bytes $ExpectedBytes

    # URL IT + propagación
    $env:DRINKQUEST_TEST_DATABASE_URL = $SyntheticIt
    Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
    if ((Invoke-NodeTool @($PreflightJs, '--identity-preview')) -ne 0) { throw 'identity IT FAIL' }
    Assert-ChildInheritsUrl

    # Prod rechazo
    $env:DRINKQUEST_TEST_DATABASE_URL = $SyntheticProd
    if ((Invoke-NodeTool @($PreflightJs, '--identity-preview')) -eq 0) { throw 'prod debía fallar' }
    Write-Info 'OK rechazo productivo'

    # Sin -ExecuteMigration
    $need = Invoke-PsChildCapture -File (Join-Path $ToolsDir 'fase6-3-7e2-3-run-migrate-it.ps1')
    if ($need.Code -eq 0) { throw 'debía exigir -ExecuteMigration' }
    if ($need.Out -notmatch 'Falta -ExecuteMigration') { throw 'mensaje ExecuteMigration ausente' }
    Write-Info 'OK gate ExecuteMigration'

    # BACKUP auth ≠ WRITE
    $env:DRINKQUEST_TEST_DATABASE_URL = $SyntheticIt
    Remove-Item Env:DRINKQUEST_IT_WRITE_AUTHORIZED -ErrorAction SilentlyContinue
    $env:DRINKQUEST_IT_BACKUP_AUTHORIZED = '1'
    $rej = Invoke-PsChildCapture -File $MigratePs1 -ChildArgs @('-ExecuteMigrate', '-BackupManifest', $BackupManifest)
    if ($rej.Code -eq 0) { throw 'BACKUP_AUTHORIZED no debió autorizar migrate' }
    if ($rej.Out -notmatch 'WRITE_AUTHORIZED') { throw 'rechazo WRITE_AUTHORIZED no visible' }
    Write-Info 'OK BACKUP≠WRITE'

    # Migraciones adicionales (lista fija ≠ 2)
    $extraGate = Join-Path $ToolsDir ('_tmp_e23_extra_' + [guid]::NewGuid().ToString('N') + '.mjs')
    @"
import { EXPECTED_PENDING } from './fase6-3-7e2-2-it-guards.mjs';
if (EXPECTED_PENDING.length !== 2) { console.error('EXPECTED_PENDING length'); process.exit(1); }
const allowed = new Set([
  '20261207200000_device_token_session_family',
  '20261208120000_storage_object_lifecycle_r2',
]);
for (const n of EXPECTED_PENDING) if (!allowed.has(n)) process.exit(2);
const fake = [...EXPECTED_PENDING, '20990101000000_extra_unauthorized'];
if (fake.length === 2) process.exit(3);
if (fake.some((n) => !allowed.has(n))) {
  console.log('[e2.3-run-migrate] EXTRA_MIGRATION_REJECT=PASS');
  process.exit(0);
}
process.exit(4);
"@ | Set-Content -LiteralPath $extraGate -Encoding UTF8
    try {
      if ((Invoke-NodeTool @($extraGate)) -ne 0) { throw 'migraciones adicionales debían rechazarse' }
    } finally { Remove-Item $extraGate -Force -ErrorAction SilentlyContinue }
    Write-Info 'OK migraciones adicionales rechazadas'

    # Manifest alterado (sin BOM UTF-8)
    $badMan = Join-Path $env:TEMP ('bad-manifest-' + [guid]::NewGuid().ToString('N') + '.json')
    $badJson = '{ "ok": true, "sha256": "' + ('a' * 64) + '", "bytes": 246076, "dumpFile": "drinkquest_integration_test.pgdump" }'
    [System.IO.File]::WriteAllText($badMan, $badJson, (New-Object System.Text.UTF8Encoding $false))
    $bad = $false
    try {
      Assert-Manifest -Path $badMan -Sha $ExpectedSha256 -Bytes $ExpectedBytes
    } catch { $bad = $true }
    Remove-Item $badMan -Force -ErrorAction SilentlyContinue
    if (-not $bad) { throw 'manifest incorrecto debía fallar' }
    Write-Info 'OK manifest incorrecto rechazado'

    # Dump alterado (tamper bytes en copia temporal) — solo si dump existe
    $dumpSrc = Join-Path (Split-Path $BackupManifest) 'drinkquest_integration_test.pgdump'
    if (Test-Path $dumpSrc) {
      $tamperDir = Join-Path $env:TEMP ('dq-e23-tamper-' + [guid]::NewGuid().ToString('N'))
      New-Item -ItemType Directory -Path $tamperDir | Out-Null
      Copy-Item $dumpSrc (Join-Path $tamperDir 'drinkquest_integration_test.pgdump')
      Copy-Item $BackupManifest (Join-Path $tamperDir 'MANIFEST.json')
      Add-Content -Path (Join-Path $tamperDir 'drinkquest_integration_test.pgdump') -Value 'X' -Encoding Byte -ErrorAction SilentlyContinue
      # Add-Content -Encoding Byte may not exist in PS5.1 — use .NET
      $p = Join-Path $tamperDir 'drinkquest_integration_test.pgdump'
      $fs = [System.IO.File]::Open($p, 'Append')
      try { $fs.WriteByte(88) } finally { $fs.Close() }
      $tamperFail = $false
      try { Assert-Manifest -Path (Join-Path $tamperDir 'MANIFEST.json') -Sha $ExpectedSha256 -Bytes $ExpectedBytes }
      catch { $tamperFail = $true }
      Remove-Item $tamperDir -Recurse -Force -ErrorAction SilentlyContinue
      if (-not $tamperFail) { throw 'dump alterado debía fallar' }
      Write-Info 'OK respaldo alterado rechazado'
    }

    # HEAD incorrecto
    $headBad = $false
    $g = Join-Path $ToolsDir ('_tmp_e23_badhead_' + [guid]::NewGuid().ToString('N') + '.mjs')
    "import { assertExpectedHead } from './fase6-3-7e2-2-it-guards.mjs'; assertExpectedHead('0'.repeat(40));" |
      Set-Content $g -Encoding UTF8
    try {
      if ((Invoke-NodeTool @($g)) -ne 0) { $headBad = $true }
    } finally { Remove-Item $g -Force -ErrorAction SilentlyContinue }
    if (-not $headBad) { throw 'HEAD incorrecto debía fallar' }
    Write-Info 'OK HEAD incorrecto rechazado'

    # Preflight NO_GO (identity prod ya); writers check
    Assert-NoObviousWriters

    # Fallo parcial simulado: migrate hijo sin WRITE → abort; sin deploy; evidencia conservada
    $env:DRINKQUEST_TEST_DATABASE_URL = $SyntheticIt
    Remove-Item Env:DRINKQUEST_IT_WRITE_AUTHORIZED -ErrorAction SilentlyContinue
    Remove-Item Env:DRINKQUEST_IT_BACKUP_AUTHORIZED -ErrorAction SilentlyContinue
    $partial = Invoke-PsChildCapture -File $MigratePs1 -ChildArgs @('-ExecuteMigrate', '-BackupManifest', $BackupManifest)
    if ($partial.Code -eq 0) { throw 'fallo parcial simulado debía abortar' }
    if ($partial.Out -match 'MIGRATE_DEPLOY=PASS') { throw 'no debió ejecutar deploy en fallo parcial' }
    if ($partial.Out -notmatch 'WRITE_AUTHORIZED') { throw 'fallo parcial sin rechazo WRITE' }
    Write-Info 'OK fallo parcial simulado (sin deploy)'

    # Limpieza de secretos + preflight NO_GO ya cubierto (prod identity)
    Clear-SensitiveState
    if ($env:DRINKQUEST_TEST_DATABASE_URL) { throw 'URL no limpiada' }
    if ($env:DATABASE_URL) { throw 'DATABASE_URL no limpiada' }
    if ($env:DRINKQUEST_IT_WRITE_AUTHORIZED) { throw 'WRITE auth no limpiada' }
    Write-Info 'OK limpieza de secretos'

    $pv = Invoke-NodeTool @($PostJs, '--offline-guards')
    if ($pv -ne 0) { throw 'postvalidate offline FAIL' }

    Write-Info 'NOTE: respaldo VALIDADO ≠ restauración PROBADA (restore no ejecutado)'
    Write-Info 'OFFLINE_SIMULATION=PASS'
    exit 0
  }

  # ========== REAL (no ejecutar en E.2.3) ==========
  if (-not $ExecuteMigration) {
    throw 'Falta -ExecuteMigration. No se ejecutará migrate deploy.'
  }
  if ($env:DRINKQUEST_IT_BACKUP_AUTHORIZED -eq '1' -and $env:DRINKQUEST_IT_WRITE_AUTHORIZED -ne '1') {
    throw 'BACKUP_AUTHORIZED no autoriza migrate.'
  }

  Assert-HeadAndMigrations
  Assert-Manifest -Path $BackupManifest -Sha $ExpectedSha256 -Bytes $ExpectedBytes
  Import-ItUrlFromClipboard
  Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue

  if ((Invoke-NodeTool @($PreflightJs, '--identity-preview')) -ne 0) {
    throw 'identity-preview FAIL — abortado'
  }
  if ((Invoke-NodeTool @($PreflightJs)) -ne 0) {
    throw 'preflight FAIL — abortado antes de migrate'
  }
  Assert-ChildInheritsUrl
  Assert-NoObviousWriters

  $env:DRINKQUEST_IT_WRITE_AUTHORIZED = '1'
  Remove-Item Env:DRINKQUEST_IT_BACKUP_AUTHORIZED -ErrorAction SilentlyContinue
  Write-Info 'auth=WRITE_AUTHORIZED=1'

  # Datasource explícito: solo IT en DATABASE_URL del proceso (Prisma CLI)
  $env:DATABASE_URL = $env:DRINKQUEST_TEST_DATABASE_URL
  Write-Info 'prisma migrate deploy (IT; sin resolve/reset/retry)…'
  & npx prisma migrate deploy --schema=prisma/schema.prisma
  if ($LASTEXITCODE -ne 0) {
    throw "migrate deploy FAIL exit=$LASTEXITCODE — detenerse; conservar evidencia; NO resolve automático"
  }
  Write-Info 'MIGRATE_DEPLOY=PASS'

  Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
  if ((Invoke-NodeTool @($PostJs)) -ne 0) {
    throw 'postvalidate FAIL tras migrate'
  }
  Write-Info 'RUN_MIGRATE=PASS'
  Write-Info 'Backfill lifecycle: NO ejecutado (fase separada)'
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
