#Requires -Version 5.1
<#
.SYNOPSIS
  Runner unificado E.4.3 / E.4.3a para pruebas Redis IT (R1-R8).

.DESCRIPTION
  Identidad estricta: host regional pinneado + Service ID (username Render)
  confirmado independientemente. OfflineSimulation sin conectar Redis.
  No usa .env, no REDIS_URL productiva, no FLUSHDB/FLUSHALL.
#>
param(
  [switch]$ExecuteRedisTests,
  [switch]$OfflineSimulation,
  [switch]$KeepClipboard,
  [int]$TimeoutMs = 90000,
  [string]$ExpectedRedisHost = 'ohio-keyvalue.render.com',
  [string]$ExpectedRedisServiceId = '',
  [string]$ExpectedHead = 'ce78b797970aedd85980c1366f9e29a11d094631'
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$ToolsDir = $PSScriptRoot
$RepoRoot = Split-Path -Parent $ToolsDir
$HarnessJs = Join-Path $ToolsDir 'fase6-3-7e4-3-redis-it-harness.mjs'
$PinnedHost = 'ohio-keyvalue.render.com'

Set-Location -LiteralPath $RepoRoot

function Write-Info([string]$Msg) { Write-Host "[e4.3-run-redis] $Msg" }

function Clear-SensitiveState {
  Remove-Item Env:DRINKQUEST_REDIS_IT_URL -ErrorAction SilentlyContinue
  Remove-Item Env:DRINKQUEST_IT_REDIS_TEST_AUTHORIZED -ErrorAction SilentlyContinue
  Remove-Item Env:REDIS_URL -ErrorAction SilentlyContinue
  Remove-Item Env:E35_DIAG_TIMEOUT_MS -ErrorAction SilentlyContinue
  Remove-Item Env:NODE_ENV -ErrorAction SilentlyContinue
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

function Invoke-SupervisedNode {
  param(
    [Parameter(Mandatory = $true)][string]$ScriptPath,
    [string[]]$ScriptArgs = @(),
    [int]$TimeoutMilliseconds = 90000,
    [string]$WorkingDirectory = $RepoRoot
  )

  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = 'node'
  $escaped = New-Object System.Collections.ArrayList
  [void]$escaped.Add('"' + ($ScriptPath -replace '"', '\"') + '"')
  foreach ($a in @($ScriptArgs)) {
    $s = [string]$a
    if ($s -match '[\s"]') { [void]$escaped.Add('"' + ($s -replace '"', '\"') + '"') }
    else { [void]$escaped.Add($s) }
  }
  $psi.Arguments = [string]::Join(' ', $escaped.ToArray())
  $psi.WorkingDirectory = $WorkingDirectory
  $psi.UseShellExecute = $false
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.CreateNoWindow = $true

  $proc = New-Object System.Diagnostics.Process
  $proc.StartInfo = $psi
  $started = $proc.Start()
  if (-not $started) {
    return @{ Outcome='START_FAIL'; ExitCode=$null; TimedOut=$false; HasExited=$false; StdOut=''; StdErr=''; Killed=$false }
  }

  $outTask = $proc.StandardOutput.ReadToEndAsync()
  $errTask = $proc.StandardError.ReadToEndAsync()

  $finished = $proc.WaitForExit($TimeoutMilliseconds)
  if (-not $finished) {
    $killed = $false
    try {
      if (-not $proc.HasExited) { $proc.Kill(); $killed = $true }
      [void]$proc.WaitForExit(15000)
    } catch { }
    return @{
      Outcome='TIMEOUT'; ExitCode=$null; TimedOut=$true; HasExited=[bool]$proc.HasExited;
      StdOut=($outTask.Result); StdErr=($errTask.Result); Killed=$killed
    }
  }

  $proc.WaitForExit()
  $stdout = $outTask.Result
  $stderr = $errTask.Result
  $proc.Refresh()
  $code = [int]$proc.ExitCode
  return @{
    Outcome = $(if ($code -eq 0) { 'EXIT_0' } else { 'EXIT_NONZERO' })
    ExitCode = $code
    TimedOut = $false
    HasExited = $true
    StdOut = $stdout
    StdErr = $stderr
    Killed = $false
  }
}

function Write-SupervisedResult($r) {
  if ($r.StdOut) { $r.StdOut -split "`r?`n" | ForEach-Object { if ($_ -ne '') { Write-Host $_ } } }
  if ($r.StdErr) { $r.StdErr -split "`r?`n" | ForEach-Object { if ($_ -ne '') { Write-Host $_ } } }
  Write-Info ("supervisor outcome={0} exit={1} timed_out={2} has_exited={3} killed={4}" -f $r.Outcome, $(if ($null -eq $r.ExitCode) { 'null' } else { $r.ExitCode }), $r.TimedOut, $r.HasExited, $r.Killed)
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
  Write-Info "expected_host=$ExpectedRedisHost"

  if (-not (Test-Path -LiteralPath $HarnessJs)) { throw 'Falta harness E.4.3' }

  if ($OfflineSimulation) {
    Write-Info 'mode=OfflineSimulation'
    if ($ExecuteRedisTests) { throw 'OfflineSimulation no admite -ExecuteRedisTests' }

    Clear-SensitiveState

    if ((Invoke-NodeTool @($HarnessJs, '--offline')) -ne 0) { throw 'harness offline FAIL' }

    if ($TimeoutMs -lt 10000 -or $TimeoutMs -gt 240000) { throw 'TimeoutMs fuera de rango' }
    Write-Info 'OK timeout range'

    $synId = 'red-it000000000000000001'
    $otherId = 'red-other00000000000002'

    # Host + Service ID correctos
    $env:DRINKQUEST_REDIS_IT_URL = "rediss://${synId}:synthetic@${PinnedHost}:6379"
    if ((Invoke-NodeTool @($HarnessJs, '--identity-preview', '--expected-host', $PinnedHost, '--expected-service-id', $synId)) -ne 0) {
      throw 'identity preview IT correcto FAIL'
    }
    Write-Info 'OK host+service_id IT'

    # Mismo host regional, otro Service ID
    $env:DRINKQUEST_REDIS_IT_URL = "rediss://${otherId}:synthetic@${PinnedHost}:6379"
    if ((Invoke-NodeTool @($HarnessJs, '--identity-preview', '--expected-host', $PinnedHost, '--expected-service-id', $synId)) -eq 0) {
      throw 'debía rechazar otro Service ID en mismo host'
    }
    Write-Info 'OK rechazo otro Service ID'

    # Credenciales ausentes
    $env:DRINKQUEST_REDIS_IT_URL = "rediss://${synId}@${PinnedHost}:6379"
    if ((Invoke-NodeTool @($HarnessJs, '--identity-preview', '--expected-host', $PinnedHost, '--expected-service-id', $synId)) -eq 0) {
      throw 'debía rechazar password ausente'
    }
    Write-Info 'OK rechazo credenciales ausentes'

    # redis:// sin TLS
    $env:DRINKQUEST_REDIS_IT_URL = "redis://${synId}:synthetic@${PinnedHost}:6379"
    if ((Invoke-NodeTool @($HarnessJs, '--identity-preview', '--expected-host', $PinnedHost, '--expected-service-id', $synId)) -eq 0) {
      throw 'debía rechazar redis:// sin TLS'
    }
    Write-Info 'OK rechazo redis://'

    # DB distinta de 0
    $env:DRINKQUEST_REDIS_IT_URL = "rediss://${synId}:synthetic@${PinnedHost}:6379/22"
    if ((Invoke-NodeTool @($HarnessJs, '--identity-preview', '--expected-host', $PinnedHost, '--expected-service-id', $synId)) -eq 0) {
      throw 'debía rechazar DB != 0'
    }
    Write-Info 'OK rechazo DB != 0'

    # URL productiva / host no pinneado
    $env:DRINKQUEST_REDIS_IT_URL = "rediss://${synId}:synthetic@prod.redis.example.com:6379"
    if ((Invoke-NodeTool @($HarnessJs, '--identity-preview', '--expected-host', $PinnedHost, '--expected-service-id', $synId)) -eq 0) {
      throw 'debía rechazar host productivo'
    }
    Write-Info 'OK rechazo URL productiva'

    # username default → NO_GO
    $env:DRINKQUEST_REDIS_IT_URL = "rediss://default:synthetic@${PinnedHost}:6379"
    if ((Invoke-NodeTool @($HarnessJs, '--identity-preview', '--expected-host', $PinnedHost, '--expected-service-id', $synId)) -eq 0) {
      throw 'debía rechazar username default (NO_GO)'
    }
    Write-Info 'OK rechazo default username NO_GO'

    $need = Invoke-PsChildCapture -File (Join-Path $ToolsDir 'fase6-3-7e4-3-run-redis-it-tests.ps1')
    if ($need.Code -eq 0) { throw 'debía exigir -ExecuteRedisTests' }
    if ($need.Out -notmatch 'Falta -ExecuteRedisTests') { throw 'mensaje ExecuteRedisTests ausente' }
    Write-Info 'OK gate ExecuteRedisTests'

    # Sin Service ID en Execute path
    $needSid = Invoke-PsChildCapture -File (Join-Path $ToolsDir 'fase6-3-7e4-3-run-redis-it-tests.ps1') -ChildArgs @(
      '-ExecuteRedisTests', '-ExpectedRedisHost', $PinnedHost
    )
    if ($needSid.Code -eq 0) { throw 'debía exigir -ExpectedRedisServiceId' }
    if ($needSid.Out -notmatch 'ExpectedRedisServiceId') { throw 'mensaje ExpectedRedisServiceId ausente' }
    Write-Info 'OK gate ExpectedRedisServiceId'

    Remove-Item Env:DRINKQUEST_REDIS_IT_URL -ErrorAction SilentlyContinue
    if ((Invoke-NodeTool @($HarnessJs, '--identity-preview', '--expected-host', $PinnedHost, '--expected-service-id', $synId)) -eq 0) {
      throw 'identity sin URL debía fallar'
    }
    Write-Info 'OK identity sin URL'

    Clear-SensitiveState
    if ($env:DRINKQUEST_REDIS_IT_URL) { throw 'URL Redis no limpiada' }
    Write-Info 'OK limpieza secretos'
    Write-Info 'OFFLINE_SIMULATION=PASS'
    exit 0
  }

  if (-not $ExecuteRedisTests) {
    throw 'Falta -ExecuteRedisTests. No se conectará a Redis IT ni se ejecutará R1-R8.'
  }

  if ([string]::IsNullOrWhiteSpace($ExpectedRedisHost)) {
    throw 'Falta -ExpectedRedisHost (hostname exacto de Redis IT confirmado).'
  }
  if ($ExpectedRedisHost.Trim().ToLowerInvariant() -ne $PinnedHost) {
    throw "ExpectedRedisHost debe ser exactamente $PinnedHost (host regional IT confirmado)."
  }
  if ([string]::IsNullOrWhiteSpace($ExpectedRedisServiceId)) {
    throw 'Falta -ExpectedRedisServiceId (Service ID red-… confirmado independientemente en Render).'
  }
  if ($ExpectedRedisServiceId -notmatch '^red-[a-z0-9]+$') {
    throw 'ExpectedRedisServiceId formato inválido (esperado red-…).'
  }

  Import-RedisUrlFromClipboard
  Remove-Item Env:REDIS_URL -ErrorAction SilentlyContinue
  Remove-Item Env:DRINKQUEST_IT_WRITE_AUTHORIZED -ErrorAction SilentlyContinue

  if ((Invoke-NodeTool @(
    $HarnessJs, '--identity-preview',
    '--expected-host', $ExpectedRedisHost,
    '--expected-service-id', $ExpectedRedisServiceId
  )) -ne 0) {
    throw 'identity-preview Redis FAIL'
  }

  $env:DRINKQUEST_IT_REDIS_TEST_AUTHORIZED = '1'
  if ($env:DRINKQUEST_IT_REDIS_TEST_AUTHORIZED -ne '1') {
    throw 'Falta autorización explícita DRINKQUEST_IT_REDIS_TEST_AUTHORIZED=1'
  }

  $runId = [guid]::NewGuid().ToString('N').Substring(0, 8)
  $waitMs = [Math]::Max($TimeoutMs + 30000, 120000)
  Write-Info "run_id=$runId executing R1-R8..."
  Write-Info ("service_id_fp hint: confirmado independientemente; no se imprime Service ID completo en live logs del runner")

  $result = Invoke-SupervisedNode -ScriptPath $HarnessJs -ScriptArgs @(
    '--live',
    '--expected-host', $ExpectedRedisHost,
    '--expected-service-id', $ExpectedRedisServiceId,
    '--run-id', $runId,
    '--timeout-ms', [string]$TimeoutMs
  ) -TimeoutMilliseconds $waitMs
  Write-SupervisedResult $result

  if ($result.Outcome -eq 'TIMEOUT') { throw 'REDIS_HARNESS_TIMEOUT' }
  if ($result.Outcome -eq 'START_FAIL') { throw 'REDIS_HARNESS_START_FAIL' }
  if ($null -eq $result.ExitCode) { throw 'REDIS_HARNESS_EXITCODE_NULL' }
  if (-not $result.HasExited) { throw 'REDIS_HARNESS_NOT_EXITED' }
  if ($result.ExitCode -ne 0) { throw ("REDIS_HARNESS_FAIL exit={0}" -f $result.ExitCode) }
  if ($result.StdOut -notmatch 'RUN_REDIS_R1_R8=PASS') {
    throw 'REDIS_HARNESS_PASS_MARKER_MISSING'
  }
  if ($result.Killed) { throw 'REDIS_HARNESS_KILLED' }

  Write-Info 'RUN_REDIS_IT_TESTS=PASS'
  Write-Info 'TERMINATION=CONFIRMED (ExitCode=0 HasExited=1 Killed=0)'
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
