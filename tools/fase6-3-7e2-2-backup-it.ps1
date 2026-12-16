#Requires -Version 5.1
<#
.SYNOPSIS
  Prepara / ejecuta respaldo pg_dump de PostgreSQL IT (formato custom -Fc).

.DESCRIPTION
  Por defecto SOLO prepara (cliente pg_dump/pg_restore, rutas, gates).
  -ExecuteDump requiere:
    DRINKQUEST_IT_BACKUP_AUTHORIZED=1   (NO reutilizar WRITE_AUTHORIZED de migrate)
    DRINKQUEST_TEST_DATABASE_URL        (IT pinneada)

  Salida por defecto FUERA del repo backend:
    <vesper>\backups\fase6-3-7e2-2-pg-it-<stamp>\

  Dump incluye esquema + datos + _prisma_migrations (pg_dump completo de la DB).
  Genera SHA-256 + MANIFEST.json vía validate-backup.mjs.
  Aplica ACL restringida al directorio de salida (usuario actual).

  No imprime secretos. Limpia PGPASSWORD/URL en finally.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e2-2-backup-it.ps1

.EXAMPLE
  $env:DRINKQUEST_IT_BACKUP_AUTHORIZED='1'
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e2-2-backup-it.ps1 -ExecuteDump
#>
param(
  [switch]$ExecuteDump,
  [string]$OutDir
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$ToolsDir = $PSScriptRoot
$RepoRoot = Split-Path -Parent $ToolsDir
$VesperRoot = Split-Path -Parent $RepoRoot
Set-Location -LiteralPath $RepoRoot

$PinnedHost = 'dpg-dc70vra9lscs73br5j0g-a.ohio-postgres.render.com'
$PinnedDb = 'drinkquest_integration_test'
$PinnedUser = 'drinkquest_test_v2'
$PinnedPort = '5432'
$BackupAuthEnv = 'DRINKQUEST_IT_BACKUP_AUTHORIZED'
$WriteAuthEnv = 'DRINKQUEST_IT_WRITE_AUTHORIZED'

function Write-Info([string]$Msg) { Write-Host "[e2.2-backup] $Msg" }

function Clear-CredEnv {
  Remove-Item Env:DRINKQUEST_TEST_DATABASE_URL -ErrorAction SilentlyContinue
  Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
  Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
  Remove-Item Env:PGUSER -ErrorAction SilentlyContinue
  Remove-Item Env:PGHOST -ErrorAction SilentlyContinue
  Remove-Item Env:PGDATABASE -ErrorAction SilentlyContinue
  Remove-Item Env:PGPORT -ErrorAction SilentlyContinue
}

function Find-PgClient([string]$Name) {
  $cmd = Get-Command $Name -ErrorAction SilentlyContinue
  if ($cmd) { return [string]$cmd.Source }
  $candidates = @(
    "C:\Program Files\PostgreSQL\18\bin\$Name.exe",
    "C:\Program Files\PostgreSQL\17\bin\$Name.exe",
    "C:\Program Files\PostgreSQL\16\bin\$Name.exe"
  )
  foreach ($c in $candidates) {
    if (Test-Path -LiteralPath $c) { return $c }
  }
  return $null
}

function Protect-BackupDirectory([string]$Dir) {
  # Restringir ACL al usuario actual (Best Effort en NTFS).
  try {
    $user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
    & icacls.exe $Dir /inheritance:r | Out-Null
    & icacls.exe $Dir /grant:r (${user} + ':(OI)(CI)F') | Out-Null
    Write-Info "acl_user=$user inheritance=removed"
  }
  catch {
    Write-Info 'acl_warn=no se pudo endurecer ACL (continúa)'
  }
}

function Assert-OutDirNotInGitTracking([string]$Dir) {
  $full = [System.IO.Path]::GetFullPath($Dir)
  $repoBackups = [System.IO.Path]::GetFullPath((Join-Path $RepoRoot 'backups'))
  # Preferir fuera de backend/; si está bajo backend/backups, ok solo porque .gitignore lo excluye — avisar.
  if ($full.StartsWith($repoBackups, [System.StringComparison]::OrdinalIgnoreCase)) {
    Write-Info 'AVISO: OutDir bajo backend/backups (gitignored). Preferible <vesper>/backups fuera del módulo.'
  }
}

try {
  Write-Info 'mode=prepare'
  Write-Info "ps_version=$($PSVersionTable.PSVersion)"
  Write-Info "expected_host=$PinnedHost"
  Write-Info "expected_database=$PinnedDb"
  Write-Info "expected_user=$PinnedUser"
  Write-Info "expected_port=$PinnedPort"
  Write-Info "backup_auth_env=$BackupAuthEnv (dump)"
  Write-Info "write_auth_env=$WriteAuthEnv (migrate ONLY — no autoriza dump)"

  # Gate: WRITE_AUTHORIZED no basta para dump
  if ($ExecuteDump -and $env:DRINKQUEST_IT_WRITE_AUTHORIZED -eq '1' -and $env:DRINKQUEST_IT_BACKUP_AUTHORIZED -ne '1') {
    throw 'ExecuteDump rechazado: DRINKQUEST_IT_WRITE_AUTHORIZED no autoriza respaldo. Use DRINKQUEST_IT_BACKUP_AUTHORIZED=1.'
  }

  $pgDump = Find-PgClient 'pg_dump'
  $pgRestore = Find-PgClient 'pg_restore'
  if ($pgDump) { Write-Info "pg_dump=$pgDump" } else { Write-Info 'pg_dump=MISSING' }
  if ($pgRestore) { Write-Info "pg_restore=$pgRestore" } else { Write-Info 'pg_restore=MISSING' }

  if (-not $OutDir) {
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    # Fuera de backend/ (no dentro del working tree del módulo)
    $OutDir = Join-Path $VesperRoot "backups\fase6-3-7e2-2-pg-it-$stamp"
  }
  # No sobrescribir: si existe, fallar
  if ((Test-Path -LiteralPath $OutDir) -and (Get-ChildItem -LiteralPath $OutDir -Force -ErrorAction SilentlyContinue | Measure-Object).Count -gt 0) {
    throw "OutDir no vacío (no sobrescribir): $OutDir"
  }
  New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
  Protect-BackupDirectory -Dir $OutDir
  Assert-OutDirNotInGitTracking -Dir $OutDir
  Write-Info "out_dir=$OutDir"

  $prep = [ordered]@{
    preparedAt = (Get-Date).ToUniversalTime().ToString('o')
    host = $PinnedHost
    database = $PinnedDb
    user = $PinnedUser
    port = $PinnedPort
    format = 'custom(-Fc)'
    includes = 'schema+data+_prisma_migrations (full database dump)'
    pgDump = $pgDump
    pgRestore = $pgRestore
    executeDumpRequested = [bool]$ExecuteDump
    backupAuthRequired = $BackupAuthEnv
    writeAuthDoesNotAuthorizeDump = $true
    note = 'Sin credenciales en este archivo.'
  }
  $prepPath = Join-Path $OutDir 'PREPARE.json'
  ($prep | ConvertTo-Json -Depth 5) | Set-Content -LiteralPath $prepPath -Encoding UTF8
  Write-Info "wrote=$prepPath"

  if (-not $ExecuteDump) {
    Write-Info 'PREPARE_ONLY=PASS (no se ejecutó pg_dump)'
    if (-not $pgDump -or -not $pgRestore) {
      Write-Info 'GO_CLIENT=NO'
      exit 2
    }
    Write-Info 'GO_CLIENT=YES'
    exit 0
  }

  if ($env:DRINKQUEST_IT_BACKUP_AUTHORIZED -ne '1') {
    throw "ExecuteDump requiere ${BackupAuthEnv}=1"
  }
  if (-not $pgDump) { throw 'pg_dump no disponible' }
  if (-not $env:DRINKQUEST_TEST_DATABASE_URL) {
    throw 'Falta DRINKQUEST_TEST_DATABASE_URL (cargar vía load-it-url.ps1)'
  }

  Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
  $prevEa = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $idLines = & node (Join-Path $ToolsDir 'fase6-3-7e2-1-postgresql-it-preflight.mjs') --identity-preview 2>&1
    $idCode = [int]$LASTEXITCODE
  }
  finally {
    $ErrorActionPreference = $prevEa
  }
  foreach ($line in @($idLines)) { Write-Host ([string]$line) }
  if ($idCode -ne 0) { throw 'identity-preview FAIL' }

  $parseFile = Join-Path $ToolsDir ('_tmp_e22_parse_' + [guid]::NewGuid().ToString('N') + '.mjs')
  $parseJs = @'
import { evaluateItUrlFromEnv } from './fase6-3-7e2-2-it-guards.mjs';
const r = evaluateItUrlFromEnv();
if (!r.ok) { console.error(r.error); process.exit(2); }
const raw = process.env.DRINKQUEST_TEST_DATABASE_URL;
const u = new URL(raw.replace(/^postgresql:/i,'http:').replace(/^postgres:/i,'http:'));
// stdout JSON solo consumido por el runner; no se escribe a disco.
process.stdout.write(JSON.stringify({
  host: r.identity.host,
  port: r.identity.port || '5432',
  database: r.identity.database,
  user: r.identity.user,
  password: decodeURIComponent(u.password || '')
}));
'@
  try {
    Set-Content -LiteralPath $parseFile -Value $parseJs -Encoding UTF8
    $ErrorActionPreference = 'Continue'
    $json = & node $parseFile 2>&1 | Where-Object { $_ -is [string] -or $_.ToString() } | Out-String
    $parseCode = [int]$LASTEXITCODE
    $ErrorActionPreference = 'Stop'
    if ($parseCode -ne 0) { throw 'parse URL FAIL' }
    # Tomar última línea JSON (ignorar ruido)
    $jsonLine = ($json -split "`n" | ForEach-Object { $_.Trim() } | Where-Object { $_.StartsWith('{') } | Select-Object -Last 1)
    $parts = $jsonLine | ConvertFrom-Json
    if ($parts.host -ne $PinnedHost -or $parts.database -ne $PinnedDb -or $parts.user -ne $PinnedUser) {
      throw 'identidad parseada no pinneada'
    }
    if ([string]$parts.port -ne $PinnedPort) { throw 'puerto no pinneado' }

    $env:PGPASSWORD = [string]$parts.password
    $dumpFile = Join-Path $OutDir 'drinkquest_integration_test.pgdump'
    Write-Info 'ejecutando pg_dump -Fc (schema+data+prisma history; sin log de secretos)…'
    # Dump completo de la base IT (incluye public._prisma_migrations).
    & $pgDump `
      -h $parts.host `
      -p $parts.port `
      -U $parts.user `
      -d $parts.database `
      -Fc `
      --no-owner `
      --no-acl `
      -f $dumpFile
    if ($LASTEXITCODE -ne 0) { throw "pg_dump exit=$LASTEXITCODE" }
    Write-Info "dump_file=$dumpFile"

    $ErrorActionPreference = 'Continue'
    $vLines = & node (Join-Path $ToolsDir 'fase6-3-7e2-2-validate-backup.mjs') --dump $dumpFile --out-dir $OutDir 2>&1
    $vCode = [int]$LASTEXITCODE
    $ErrorActionPreference = 'Stop'
    foreach ($line in @($vLines)) { Write-Host ([string]$line) }
    if ($vCode -ne 0) { throw 'validate-backup FAIL' }

    Protect-BackupDirectory -Dir $OutDir
    Write-Info 'BACKUP_EXECUTE=PASS'
  }
  finally {
    if (Test-Path -LiteralPath $parseFile) {
      Remove-Item -LiteralPath $parseFile -Force -ErrorAction SilentlyContinue
    }
    Clear-CredEnv
  }
}
catch {
  Clear-CredEnv
  throw
}
