#Requires -Version 5.1
<#
.SYNOPSIS
  Runner unificado de respaldo PostgreSQL IT (mismo proceso PowerShell).

.DESCRIPTION
  Evita el fallo de variables perdidas al lanzar load-it-url.ps1 en un PowerShell hijo.
  Todo ocurre en UN proceso (salvo el dump, que hereda el env del padre):

    1) Carga URL IT desde portapapeles (o -SyntheticUrlIT en offline)
    2) identity-preview
    3) preflight READ ONLY (omitido en -OfflineSimulation salvo identity)
    4) Exige -ExecuteBackup
    5) DRINKQUEST_IT_BACKUP_AUTHORIZED=1 (NUNCA WRITE_AUTHORIZED)
    6) Invoca fase6-3-7e2-2-backup-it.ps1 -ExecuteDump (hereda URL)
    7) finally: limpia URL, auth, PGPASSWORD, portapapeles

.EXAMPLE
  # Respaldo real (usuario): copiar External URL IT al portapapeles, luego:
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e2-2-run-backup-it.ps1 -ExecuteBackup

.EXAMPLE
  # Offline (sin red / sin pg_dump):
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e2-2-run-backup-it.ps1 -OfflineSimulation
#>
param(
  [switch]$ExecuteBackup,
  [switch]$OfflineSimulation,
  [switch]$KeepClipboard,
  [string]$OutDir,
  # E2 = histórico (baseline 58 + pending device/storage). E9 = baseline 60 + e93/e94.
  [ValidateSet('E2', 'E9')]
  [string]$PreflightProfile = 'E2'
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$ToolsDir = $PSScriptRoot
$RepoRoot = Split-Path -Parent $ToolsDir
$PreflightJs = Join-Path $ToolsDir 'fase6-3-7e2-1-postgresql-it-preflight.mjs'
$BackupPs1 = Join-Path $ToolsDir 'fase6-3-7e2-2-backup-it.ps1'
$ValidateJs = Join-Path $ToolsDir 'fase6-3-7e2-2-validate-backup.mjs'

$PinnedHost = 'dpg-dc70vra9lscs73br5j0g-a.ohio-postgres.render.com'
$PinnedDb = 'drinkquest_integration_test'
$PinnedUser = 'drinkquest_test_v2'
$SyntheticIt =
  "postgresql://${PinnedUser}:synthetic-not-a-secret@${PinnedHost}:5432/${PinnedDb}?sslmode=require"
$SyntheticProd =
  'postgresql://reader:synthetic-not-a-secret@dpg-drinkquest-db-a.ohio-postgres.render.com:5432/drinkquest?sslmode=require'

Set-Location -LiteralPath $RepoRoot

function Write-Info([string]$Msg) {
  Write-Host "[e2.2-run-backup] $Msg"
}

function Clear-SensitiveState {
  Remove-Item Env:DRINKQUEST_TEST_DATABASE_URL -ErrorAction SilentlyContinue
  Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
  Remove-Item Env:DRINKQUEST_IT_BACKUP_AUTHORIZED -ErrorAction SilentlyContinue
  Remove-Item Env:DRINKQUEST_IT_WRITE_AUTHORIZED -ErrorAction SilentlyContinue
  Remove-Item Env:DRINKQUEST_IT_PREFLIGHT_PROFILE -ErrorAction SilentlyContinue
  Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
  Remove-Item Env:PGUSER,Env:PGHOST,Env:PGDATABASE,Env:PGPORT -ErrorAction SilentlyContinue
  if (-not $KeepClipboard) {
    try {
      Set-Clipboard -Value ' '
      Set-Clipboard -Value ''
    }
    catch {
      try { cmd.exe /c 'echo.| clip' | Out-Null } catch { }
    }
  }
}

function Set-PreflightProfileEnv {
  $env:DRINKQUEST_IT_PREFLIGHT_PROFILE = $PreflightProfile
  Write-Info "preflight_profile=$PreflightProfile"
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

function Import-ItUrlFromClipboard {
  Write-Info 'Leyendo portapapeles…'
  $raw = (Get-Clipboard -Raw)
  if ($null -eq $raw) { $raw = '' }
  $raw = $raw.Trim()
  if ([string]::IsNullOrWhiteSpace($raw)) {
    throw 'Portapapeles vacío. Copie External Database URL de drinkquest-integration-test.'
  }
  if ($raw -notmatch '^(postgres|postgresql)://') {
    throw 'Portapapeles no es URL postgres/postgresql.'
  }
  if ($raw -match 'drinkquest-db' -or $raw -match '/drinkquest([?]|$)') {
    throw 'Patrón productivo en URL — abortado.'
  }
  if ($raw -notmatch '[?&]sslmode=') {
    if ($raw.Contains('?')) { $raw = $raw + '&sslmode=require' }
    else { $raw = $raw + '?sslmode=require' }
    Write-Info 'sslmode=require añadido'
  }
  $env:DRINKQUEST_TEST_DATABASE_URL = $raw
  Remove-Variable raw -ErrorAction SilentlyContinue
  if (-not $KeepClipboard) {
    try { Set-Clipboard -Value '' } catch { }
  }
}

function Assert-EnvPropagatesToChild {
  # El problema original: hijo -File no propaga vars AL padre.
  # Aquí comprobamos lo inverso: el padre ya tiene la URL y el hijo la hereda.
  if (-not $env:DRINKQUEST_TEST_DATABASE_URL) {
    throw 'URL no está en el proceso padre antes del hijo'
  }
  $probe = @'
if (-not $env:DRINKQUEST_TEST_DATABASE_URL) { Write-Output 'CHILD_URL=MISSING'; exit 9 }
if ($env:DRINKQUEST_TEST_DATABASE_URL -notmatch 'drinkquest_integration_test') { Write-Output 'CHILD_URL=WRONG'; exit 8 }
Write-Output 'CHILD_URL=OK'
exit 0
'@
  $tmp = Join-Path $env:TEMP ('dq-e22-prop-' + [guid]::NewGuid().ToString('N') + '.ps1')
  try {
    Set-Content -LiteralPath $tmp -Value $probe -Encoding UTF8
    $out = & powershell -NoProfile -ExecutionPolicy Bypass -File $tmp
    $code = [int]$LASTEXITCODE
    Write-Info ("child_probe=" + ($out | Out-String).Trim())
    if ($code -ne 0) { throw "propagación al hijo FAIL exit=$code" }
  }
  finally {
    Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
  }
}

try {
  Write-Info "ps_version=$($PSVersionTable.PSVersion)"
  Write-Info "node=$(node -v)"
  Write-Info "repo=$RepoRoot"

  if (-not (Test-Path -LiteralPath $PreflightJs)) { throw "Falta $PreflightJs" }
  if (-not (Test-Path -LiteralPath $BackupPs1)) { throw "Falta $BackupPs1" }

  # --- Offline simulation (sin red / sin pg_dump) ---
  if ($OfflineSimulation) {
    Write-Info 'mode=OfflineSimulation'
    if ($ExecuteBackup) {
      throw 'OfflineSimulation no admite -ExecuteBackup (evitar dump real).'
    }

    Set-PreflightProfileEnv
    $prof = Invoke-NodeTool @($PreflightJs, '--profile-offline-test')
    if ($prof -ne 0) { throw "profile-offline-test FAIL exit=$prof" }
    Write-Info 'OK profile-offline-test (E2 preservado + E9 fijo)'

    # A) IT sintética: identity OK + propagación
    Clear-SensitiveState
    Set-PreflightProfileEnv
    $env:DRINKQUEST_TEST_DATABASE_URL = $SyntheticIt
    Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
    $id = Invoke-NodeTool @($PreflightJs, '--identity-preview')
    if ($id -ne 0) { throw "identity IT sintética FAIL exit=$id" }
    Assert-EnvPropagatesToChild
    # Propagación del perfil al hijo (herencia de env del padre)
    $expectedProf = $PreflightProfile
    $outProf = & powershell -NoProfile -ExecutionPolicy Bypass -Command @"
if (`$env:DRINKQUEST_IT_PREFLIGHT_PROFILE -ne '$expectedProf') {
  Write-Output ('CHILD_PROFILE=WRONG got=' + `$env:DRINKQUEST_IT_PREFLIGHT_PROFILE)
  exit 7
}
Write-Output ('CHILD_PROFILE=OK value=' + `$env:DRINKQUEST_IT_PREFLIGHT_PROFILE)
exit 0
"@
    if ([int]$LASTEXITCODE -ne 0) { throw "propagación perfil FAIL: $outProf" }
    Write-Info ("child_profile_probe=" + ($outProf | Out-String).Trim())
    Write-Info 'OK identity + propagación IT + perfil'

    # B) Prod sintética: rechazo
    $env:DRINKQUEST_TEST_DATABASE_URL = $SyntheticProd
    $prod = Invoke-NodeTool @($PreflightJs, '--identity-preview')
    if ($prod -eq 0) { throw 'prod sintética debía fallar identity-preview' }
    Write-Info 'OK rechazo productivo'

    # C) Gate: invocar runner sin -ExecuteBackup ni Offline → debe fallar
    $gateFail = $false
    try {
      & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $ToolsDir 'fase6-3-7e2-2-run-backup-it.ps1') 2>&1 | Out-Host
      if ($LASTEXITCODE -ne 0) { $gateFail = $true }
    }
    catch { $gateFail = $true }
    if (-not $gateFail) { throw 'debía exigir -ExecuteBackup' }
    Write-Info 'OK gate -ExecuteBackup obligatorio'

    # D) WRITE no autoriza dump (hijo backup -ExecuteDump)
    $env:DRINKQUEST_TEST_DATABASE_URL = $SyntheticIt
    Remove-Item Env:DRINKQUEST_IT_BACKUP_AUTHORIZED -ErrorAction SilentlyContinue
    $env:DRINKQUEST_IT_WRITE_AUTHORIZED = '1'
    $rej = $false
    try {
      & powershell -NoProfile -ExecutionPolicy Bypass -File $BackupPs1 -ExecuteDump 2>&1 | Out-Host
      if ($LASTEXITCODE -ne 0) { $rej = $true }
    }
    catch { $rej = $true }
    if (-not $rej) { throw 'WRITE_AUTHORIZED no debió autorizar dump' }
    Write-Info 'OK WRITE≠BACKUP'

    # E) Simulación dump: prepare + validate fixture + auth backup en mismo proceso
    Remove-Item Env:DRINKQUEST_IT_WRITE_AUTHORIZED -ErrorAction SilentlyContinue
    $env:DRINKQUEST_IT_BACKUP_AUTHORIZED = '1'
    $env:DRINKQUEST_TEST_DATABASE_URL = $SyntheticIt
    Assert-EnvPropagatesToChild
    & powershell -NoProfile -ExecutionPolicy Bypass -File $BackupPs1 | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "backup prepare FAIL exit=$LASTEXITCODE" }
    $fx = Invoke-NodeTool @($ValidateJs, '--offline-fixture')
    if ($fx -ne 0) { throw "validate offline fixture FAIL exit=$fx" }

    # F) Preflight NO_GO simulado: sin URL / identity fail ya cubierto; full preflight no se llama offline
    Write-Info 'preflight_live=SKIPPED_IN_OFFLINE (identity-preview actúa como gate previo)'
    Write-Info 'OFFLINE_SIMULATION=PASS'
    exit 0
  }

  # --- Flujo real ---
  if (-not $ExecuteBackup) {
    throw 'Falta -ExecuteBackup (flag explícito obligatorio). No se ejecutará dump.'
  }
  if ($env:DRINKQUEST_IT_WRITE_AUTHORIZED -eq '1') {
    throw 'DRINKQUEST_IT_WRITE_AUTHORIZED está activo — este runner solo permite BACKUP_AUTHORIZED.'
  }

  Import-ItUrlFromClipboard
  Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
  Set-PreflightProfileEnv

  Write-Info 'identity-preview…'
  $idCode = Invoke-NodeTool @($PreflightJs, '--identity-preview')
  if ($idCode -ne 0) { throw "identity-preview FAIL exit=$idCode — abortado antes del dump" }

  Write-Info "preflight READ ONLY profile=$PreflightProfile…"
  $pfCode = Invoke-NodeTool @($PreflightJs, "--profile=$PreflightProfile")
  if ($pfCode -ne 0) { throw "preflight FAIL exit=$pfCode — abortado antes del dump" }
  Assert-EnvPropagatesToChild

  $env:DRINKQUEST_IT_BACKUP_AUTHORIZED = '1'
  Remove-Item Env:DRINKQUEST_IT_WRITE_AUTHORIZED -ErrorAction SilentlyContinue
  Write-Info 'auth=BACKUP_AUTHORIZED=1 (WRITE no habilitado)'

  $dumpArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $BackupPs1, '-ExecuteDump')
  if ($OutDir) { $dumpArgs += @('-OutDir', $OutDir) }

  Write-Info 'Invocando backup-it.ps1 -ExecuteDump (hereda URL del proceso)…'
  & powershell @dumpArgs
  $dumpCode = [int]$LASTEXITCODE
  if ($dumpCode -ne 0) { throw "backup ExecuteDump FAIL exit=$dumpCode" }

  Write-Info 'RUN_BACKUP=PASS'
  Write-Info 'Pegar métricas: BACKUP_EXECUTE, MANIFEST sha256/bytes, out_dir'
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
