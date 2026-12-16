#Requires -Version 5.1
<#
.SYNOPSIS
  Runner unificado diagnóstico asíncrono E.3.5 (mínimo RO + prep detectOpenHandles).

.DESCRIPTION
  -OfflineSimulation: guards, timeout config, sin PostgreSQL.
  -ExecuteMinimalDiag: Node Prisma RO mínimo (connect/query/disconnect/exit).
  -PrepareJestMinimalDetectOpenHandles: imprime comando Jest mínimo (NO ejecuta).
  -PrepareJestFullSuiteDetectOpenHandles: imprime comando suite 11 (NO ejecuta).

  No repite las 11 destructivas · no fixtures · no procesa jobs · workers off.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e3-5-run-async-diag-it.ps1 -OfflineSimulation

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e3-5-run-async-diag-it.ps1 -ExecuteMinimalDiag
#>
param(
  [switch]$ExecuteMinimalDiag,
  [switch]$OfflineSimulation,
  [switch]$SupervisorSelfTest,
  [switch]$PrepareJestMinimalDetectOpenHandles,
  [switch]$PrepareJestFullSuiteDetectOpenHandles,
  [switch]$KeepClipboard,
  [int]$TimeoutMs = 45000,
  [string]$ExpectedHead = 'ce78b797970aedd85980c1366f9e29a11d094631'
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$ToolsDir = $PSScriptRoot
$RepoRoot = Split-Path -Parent $ToolsDir
$PreflightJs = Join-Path $ToolsDir 'fase6-3-7e2-1-postgresql-it-preflight.mjs'
$MinimalJs = Join-Path $ToolsDir 'fase6-3-7e3-5-minimal-prisma-ro.mjs'

$PinnedHost = 'dpg-dc70vra9lscs73br5j0g-a.ohio-postgres.render.com'
$PinnedDb = 'drinkquest_integration_test'
$PinnedUser = 'drinkquest_test_v2'
$SyntheticIt =
  "postgresql://${PinnedUser}:synthetic-not-a-secret@${PinnedHost}:5432/${PinnedDb}?sslmode=require"
$SyntheticProd =
  'postgresql://reader:synthetic-not-a-secret@dpg-drinkquest-db-a.ohio-postgres.render.com:5432/drinkquest?sslmode=require'

Set-Location -LiteralPath $RepoRoot

function Write-Info([string]$Msg) { Write-Host "[e3.5-async-diag] $Msg" }

function Clear-SensitiveState {
  Remove-Item Env:DRINKQUEST_TEST_DATABASE_URL -ErrorAction SilentlyContinue
  Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
  Remove-Item Env:DRINKQUEST_IT_BACKUP_AUTHORIZED -ErrorAction SilentlyContinue
  Remove-Item Env:DRINKQUEST_IT_WRITE_AUTHORIZED -ErrorAction SilentlyContinue
  Remove-Item Env:DRINKQUEST_IT_DESTRUCTIVE_TEST_AUTHORIZED -ErrorAction SilentlyContinue
  Remove-Item Env:ACCOUNT_DELETION_IT,Env:COMMERCIAL_LEADS_IT,Env:E35_ASYNC_DIAG_IT -ErrorAction SilentlyContinue
  Remove-Item Env:E35_DIAG_TIMEOUT_MS -ErrorAction SilentlyContinue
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

<#
  Supervisor PS 5.1 fiable:
  - Start-Process -PassThru + WaitForExit(ms) (+/- Redirect) deja ExitCode=$null en este host.
  - En PowerShell, $null -ne 0 → $true → falso FAIL con mensaje "exit=".
  - Fix: System.Diagnostics.Process + ReadToEndAsync (stdout/stderr) + WaitForExit(ms)
    + WaitForExit() + ExitCode tipado. Kill solo en timeout.
#>
function Invoke-SupervisedNode {
  param(
    [Parameter(Mandatory = $true)][string]$ScriptPath,
    [string[]]$ScriptArgs = @(),
    [int]$TimeoutMilliseconds = 45000,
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

  try {
    $started = $proc.Start()
  } catch {
    return @{
      Outcome = 'START_FAIL'
      ExitCode = $null
      TimedOut = $false
      HasExited = $false
      StdOut = ''
      StdErr = $_.Exception.Message
      Killed = $false
    }
  }
  if (-not $started) {
    return @{
      Outcome = 'START_FAIL'
      ExitCode = $null
      TimedOut = $false
      HasExited = $false
      StdOut = ''
      StdErr = ''
      Killed = $false
    }
  }

  # Evita deadlock de buffers: leer ambas pipes en paralelo (.NET 4.5+)
  $outTask = $proc.StandardOutput.ReadToEndAsync()
  $errTask = $proc.StandardError.ReadToEndAsync()

  $finishedInTime = $proc.WaitForExit($TimeoutMilliseconds)
  $killed = $false
  if (-not $finishedInTime) {
    try {
      if (-not $proc.HasExited) {
        $proc.Kill()
        $killed = $true
      }
      [void]$proc.WaitForExit(15000)
    } catch { }
    $stdout = ''
    $stderr = ''
    try { $stdout = $outTask.Result } catch { }
    try { $stderr = $errTask.Result } catch { }
    return @{
      Outcome   = 'TIMEOUT'
      ExitCode  = $null
      TimedOut  = $true
      HasExited = [bool]$proc.HasExited
      StdOut    = $stdout
      StdErr    = $stderr
      Killed    = $killed
    }
  }

  # Asegura drenado de pipes tras WaitForExit(ms)
  $proc.WaitForExit()
  $stdout = $outTask.Result
  $stderr = $errTask.Result
  $proc.Refresh()

  if ($null -eq $proc.ExitCode -and -not $proc.HasExited) {
    return @{
      Outcome   = 'EXITCODE_UNAVAILABLE'
      ExitCode  = $null
      TimedOut  = $false
      HasExited = $false
      StdOut    = $stdout
      StdErr    = $stderr
      Killed    = $false
    }
  }

  # ExitCode es int en Process; en PS a veces aparece como valor tipado
  $code = [int]$proc.ExitCode
  $outcome = if ($code -eq 0) { 'EXIT_0' } else { 'EXIT_NONZERO' }
  return @{
    Outcome   = $outcome
    ExitCode  = $code
    TimedOut  = $false
    HasExited = $true
    StdOut    = $stdout
    StdErr    = $stderr
    Killed    = $false
  }
}

function Write-SupervisedResult {
  param($Result)
  if ($Result.StdOut) {
    foreach ($line in ($Result.StdOut -split "`r?`n")) {
      if ($line -ne '') { Write-Host $line }
    }
  }
  if ($Result.StdErr) {
    foreach ($line in ($Result.StdErr -split "`r?`n")) {
      if ($line -ne '') { Write-Host $line }
    }
  }
  Write-Info ("supervisor outcome={0} exit={1} timed_out={2} has_exited={3} killed={4}" -f `
      $Result.Outcome, `
      $(if ($null -eq $Result.ExitCode) { 'null' } else { $Result.ExitCode }), `
      $Result.TimedOut, `
      $Result.HasExited, `
      $Result.Killed)
}

function Invoke-SupervisorSelfTest {
  Write-Info 'mode=SupervisorSelfTest (Node sintéticos; sin PostgreSQL)'
  $dir = Join-Path $env:TEMP ('e35-sup-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $dir | Out-Null
  try {
    $okJs = Join-Path $dir 'exit0.js'
    $failJs = Join-Path $dir 'exit1.js'
    $hangJs = Join-Path $dir 'hang.js'
    $stderrJs = Join-Path $dir 'stderr0.js'
    Set-Content -LiteralPath $okJs -Value "console.log('SYN_EXIT_0'); process.exitCode = 0;" -Encoding UTF8
    Set-Content -LiteralPath $failJs -Value "console.error('SYN_EXIT_1'); process.exit(1);" -Encoding UTF8
    Set-Content -LiteralPath $hangJs -Value "setInterval(function () {}, 60000); console.log('SYN_HANG');" -Encoding UTF8
    Set-Content -LiteralPath $stderrJs -Value "console.error('SYN_STDERR'); console.log('SYN_STDOUT'); process.exitCode = 0;" -Encoding UTF8

    # 1) exit 0 natural (sin process.exit forzado en supervisor)
    $r0 = Invoke-SupervisedNode -ScriptPath $okJs -TimeoutMilliseconds 10000
    Write-SupervisedResult $r0
    if ($r0.Outcome -ne 'EXIT_0' -or $r0.ExitCode -ne 0 -or $r0.TimedOut) {
      throw 'selftest exit0 FAIL'
    }
    if ($r0.StdOut -notmatch 'SYN_EXIT_0') { throw 'selftest exit0 stdout FAIL' }
    Write-Info 'OK synthetic exit 0'

    # 2) exit 1
    $r1 = Invoke-SupervisedNode -ScriptPath $failJs -TimeoutMilliseconds 10000
    Write-SupervisedResult $r1
    if ($r1.Outcome -ne 'EXIT_NONZERO' -or $r1.ExitCode -ne 1) { throw 'selftest exit1 FAIL' }
    Write-Info 'OK synthetic exit 1'

    # 3) hang + timeout + kill
    $rh = Invoke-SupervisedNode -ScriptPath $hangJs -TimeoutMilliseconds 2000
    Write-SupervisedResult $rh
    if ($rh.Outcome -ne 'TIMEOUT' -or -not $rh.TimedOut -or -not $rh.Killed) {
      throw 'selftest hang/timeout FAIL'
    }
    Write-Info 'OK synthetic hang → TIMEOUT+Kill'

    # 4) stderr + exit 0
    $rs = Invoke-SupervisedNode -ScriptPath $stderrJs -TimeoutMilliseconds 10000
    Write-SupervisedResult $rs
    if ($rs.Outcome -ne 'EXIT_0' -or $rs.ExitCode -ne 0) { throw 'selftest stderr0 FAIL' }
    if ($rs.StdErr -notmatch 'SYN_STDERR') { throw 'selftest stderr capture FAIL' }
    Write-Info 'OK synthetic stderr + exit 0'

    # 5) contraste: Start-Process PassThru ExitCode nulo (documenta el bug)
    $bugOut = Join-Path $dir 'bug.out'
    $bugErr = Join-Path $dir 'bug.err'
    $bugProc = Start-Process -FilePath 'node' -ArgumentList @($okJs) -NoNewWindow -PassThru `
      -RedirectStandardOutput $bugOut -RedirectStandardError $bugErr
    [void]$bugProc.WaitForExit(10000)
    $bugProc.Refresh()
    $bugCode = $bugProc.ExitCode
    Write-Info ("legacy Start-Process ExitCode is null={0} raw=[{1}]" -f ($null -eq $bugCode), $bugCode)
    if ($null -eq $bugCode) {
      Write-Info 'OK confirmed: Start-Process ExitCode=$null explains false FAIL (null -ne 0)'
    } else {
      Write-Info 'NOTE: en este host Start-Process sí devolvió ExitCode; se mantiene supervisor .NET igual'
    }

    Write-Info 'SUPERVISOR_SELFTEST=PASS'
  }
  finally {
    Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
  }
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

function Show-JestMinimalCommand {
  Write-Info '=== Jest MÍNIMO --detectOpenHandles (NO ejecutado) ==='
  Write-Host @"
# Copiar External URL IT al portapapeles, luego:
Set-Location C:\Users\Beto\Documents\vesper\backend
`$env:NODE_ENV = 'test'
`$env:E35_ASYNC_DIAG_IT = '1'
`$env:DRINKQUEST_TEST_DATABASE_URL = (Get-Clipboard -Raw).Trim()
if (`$env:DRINKQUEST_TEST_DATABASE_URL -notmatch 'sslmode=') { `$env:DRINKQUEST_TEST_DATABASE_URL += '?sslmode=require' }
`$env:DATABASE_URL = `$env:DRINKQUEST_TEST_DATABASE_URL
# SIN --forceExit. Timeout controlado en proceso:
npx jest --runInBand --detectOpenHandles --testPathPattern=fase6-3-7e3-5-minimal-prisma.diagnostic --testTimeout=30000
# SIN --forceExit. Si el proceso no termina ~60s tras PASS: hay handle abierto. Capturar salida. Limpiar env/URL.
"@
  Write-Info 'JEST_MINIMAL_DETECT_PREP=READY'
}

function Show-JestFullSuiteCommand {
  Write-Info '=== Jest SUITE COMPLETA --detectOpenHandles (NO ejecutado; no es E.3.5 default) ==='
  Write-Host @'
# Solo si el mínimo NO reproduce el handle. Requiere auth destructiva E.3.1 + URL IT.
# Generaría +2 jobs si se reejecutan deletes — EVITAR salvo autorización explícita.
# Preferir investigación focalizada (Prisma client + TLS) antes de repetir las 11.
npx jest --runInBand --detectOpenHandles --testPathPattern=account-deletion.integration --testTimeout=120000
# SIN --forceExit. No procesar workers. Conservar PENDING=6 si no se re-ejecuta.
'@
  Write-Info 'JEST_FULL_SUITE_DETECT_PREP=READY (uso excepcional)'
}

try {
  Write-Info "ps_version=$($PSVersionTable.PSVersion) node=$(node -v)"
  Write-Info "expected_head=$ExpectedHead"
  Write-Info "timeout_ms=$TimeoutMs"

  if ($SupervisorSelfTest -and -not $OfflineSimulation -and -not $ExecuteMinimalDiag) {
    Clear-SensitiveState
    Invoke-SupervisorSelfTest
    exit 0
  }

  if ($PrepareJestMinimalDetectOpenHandles -and -not $OfflineSimulation -and -not $ExecuteMinimalDiag) {
    Show-JestMinimalCommand
    exit 0
  }
  if ($PrepareJestFullSuiteDetectOpenHandles -and -not $OfflineSimulation -and -not $ExecuteMinimalDiag) {
    Show-JestFullSuiteCommand
    exit 0
  }

  if ($OfflineSimulation) {
    Write-Info 'mode=OfflineSimulation'
    if ($ExecuteMinimalDiag) { throw 'OfflineSimulation no admite -ExecuteMinimalDiag' }
    Clear-SensitiveState

    if ((Invoke-NodeTool @($MinimalJs, '--offline')) -ne 0) { throw 'minimal --offline FAIL' }
    Invoke-SupervisorSelfTest

    if ($TimeoutMs -lt 5000 -or $TimeoutMs -gt 300000) { throw 'TimeoutMs fuera de rango' }
    Write-Info 'OK timeout range'

    $env:DRINKQUEST_TEST_DATABASE_URL = $SyntheticIt
    if ((Invoke-NodeTool @($PreflightJs, '--identity-preview')) -ne 0) { throw 'identity IT FAIL' }
    $env:DRINKQUEST_TEST_DATABASE_URL = $SyntheticProd
    if ((Invoke-NodeTool @($PreflightJs, '--identity-preview')) -eq 0) { throw 'prod debía fallar' }
    Write-Info 'OK rechazo productivo'

    $need = Invoke-PsChildCapture -File (Join-Path $ToolsDir 'fase6-3-7e3-5-run-async-diag-it.ps1')
    if ($need.Code -eq 0) { throw 'debía exigir flag' }
    if ($need.Out -notmatch 'Falta -ExecuteMinimalDiag') { throw 'mensaje ExecuteMinimalDiag ausente' }
    Write-Info 'OK gate ExecuteMinimalDiag'

    Remove-Item Env:DRINKQUEST_TEST_DATABASE_URL -ErrorAction SilentlyContinue
    if ((Invoke-NodeTool @($MinimalJs, '--live')) -eq 0) { throw 'live sin URL debía fallar' }
    Write-Info 'OK live sin URL'

    # Spec diagnóstico gated (skip sin env)
    $spec = Join-Path $RepoRoot 'src\diagnostics\fase6-3-7e3-5-minimal-prisma.diagnostic.spec.ts'
    if (-not (Test-Path -LiteralPath $spec)) { throw 'diagnostic spec ausente' }
    $specText = Get-Content -LiteralPath $spec -Raw -Encoding UTF8
    if ($specText -notmatch "E35_ASYNC_DIAG_IT === '1'") { throw 'gate E35_ASYNC_DIAG_IT ausente' }
    if ($specText -notmatch 'describe\.skip') { throw 'skip gate ausente' }
    Write-Info 'OK diagnostic spec gated'

    Show-JestMinimalCommand
    Show-JestFullSuiteCommand

    if ($env:DRINKQUEST_IT_WRITE_AUTHORIZED -eq '1') { throw 'WRITE no debe estar activo' }
    if ($env:DRINKQUEST_IT_DESTRUCTIVE_TEST_AUTHORIZED -eq '1') { throw 'DESTRUCTIVE no debe estar activo' }
    Write-Info 'OK sin WRITE/DESTRUCTIVE (diag RO)'

    # Preservación documentada
    Write-Info 'PRESERVE: PENDING jobs=6 · bars inactive=4 · shared seed drink/cat=1'
    Write-Info 'NO: 11 tests · fixtures nuevos · workers · backfill'

    Clear-SensitiveState
    if ($env:DRINKQUEST_TEST_DATABASE_URL) { throw 'URL no limpiada' }
    Write-Info 'OK limpieza secretos'
    Write-Info 'OFFLINE_SIMULATION=PASS'
    exit 0
  }

  if (-not $ExecuteMinimalDiag) {
    throw 'Falta -ExecuteMinimalDiag. No se conectará a PostgreSQL ni se ejecutará diagnóstico.'
  }

  Import-ItUrlFromClipboard
  Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
  Remove-Item Env:DRINKQUEST_IT_WRITE_AUTHORIZED -ErrorAction SilentlyContinue
  Remove-Item Env:DRINKQUEST_IT_DESTRUCTIVE_TEST_AUTHORIZED -ErrorAction SilentlyContinue
  Remove-Item Env:ACCOUNT_DELETION_IT -ErrorAction SilentlyContinue

  if ((Invoke-NodeTool @($PreflightJs, '--identity-preview')) -ne 0) {
    throw 'identity-preview FAIL'
  }
  if ((Invoke-NodeTool @($MinimalJs, '--offline')) -ne 0) {
    throw 'precheck offline FAIL'
  }

  $env:E35_DIAG_TIMEOUT_MS = [string]$TimeoutMs
  $env:NODE_ENV = 'test'
  $env:DOTENV_CONFIG_PATH = Join-Path $RepoRoot '.env.prisma-disabled-by-e35-minimal'
  $waitMs = [Math]::Max($TimeoutMs + 15000, 60000)
  Write-Info "live minimal RO (timeout_ms=$TimeoutMs wait_ms=$waitMs)…"

  # Hereda env del padre: DRINKQUEST_TEST_DATABASE_URL, E35_DIAG_TIMEOUT_MS, DOTENV_CONFIG_PATH
  $result = Invoke-SupervisedNode -ScriptPath $MinimalJs -ScriptArgs @('--live') -TimeoutMilliseconds $waitMs
  Write-SupervisedResult $result

  if ($result.Outcome -eq 'TIMEOUT') {
    throw 'MINIMAL_DIAG_TIMEOUT (proceso no terminó; no afirmar fuga Prisma/TLS solo con esto)'
  }
  if ($result.Outcome -eq 'EXITCODE_UNAVAILABLE') {
    throw 'MINIMAL_DIAG_EXITCODE_UNAVAILABLE (supervisor no pudo leer ExitCode)'
  }
  if ($result.Outcome -eq 'START_FAIL') {
    throw 'MINIMAL_DIAG_START_FAIL'
  }
  if ($null -eq $result.ExitCode) {
    throw 'MINIMAL_DIAG_EXITCODE_NULL'
  }
  if (-not $result.HasExited) {
    throw 'MINIMAL_DIAG_NOT_EXITED'
  }
  if ($result.ExitCode -ne 0) {
    throw ("minimal live FAIL exit={0}" -f $result.ExitCode)
  }
  # Terminación confirmada: ExitCode 0 + HasExited; log de éxito del hijo no basta solo
  if ($result.StdOut -notmatch 'MINIMAL_RO_LIVE=PASS') {
    throw 'MINIMAL_DIAG_MISSING_PASS_MARKER (exit 0 pero sin marcador de diagnóstico)'
  }
  if ($result.Killed) {
    throw 'MINIMAL_DIAG_KILLED (no es finalización natural)'
  }

  Write-Info 'RUN_MINIMAL_ASYNC_DIAG=PASS'
  Write-Info 'TERMINATION=CONFIRMED (ExitCode=0 HasExited=1 Killed=0)'
  Write-Info 'INTERPRET: connect/disconnect confirmado con terminación de proceso; Prisma/TLS fuga no afirmada'
  Write-Info 'NEXT: Jest mínimo --detectOpenHandles si se requiere evidencia de handles bajo Jest'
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
