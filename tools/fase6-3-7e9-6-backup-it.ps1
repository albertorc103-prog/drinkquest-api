#Requires -Version 5.1
<#
.SYNOPSIS
  E.9.6 — Respaldo PostgreSQL IT reutilizando E.2.2 (pg_dump remoto).

.DESCRIPTION
  Wrapper fino sobre fase6-3-7e2-2-run-backup-it.ps1 con perfil preflight E9:
    baseline aplicado = 60
    pendientes = e93_commercial_policies + e94_trial_eligibility

  Propaga DRINKQUEST_IT_PREFLIGHT_PROFILE=E9 y -PreflightProfile E9 al runner hijo.
  - Valida host/db/user pinned (dpg-dc70… / drinkquest_integration_test / drinkquest_test_v2).
  - Rechaza destinos productivos (guards E.2.2).
  - No inicia PostgreSQL local. No restaura. No imprime credenciales.
  - OutDir por defecto: <vesper>\backups\fase6-3-7e9-6-pg-it-<stamp>\

.EXAMPLE
  # Solo preparación / offline profile tests
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e9-6-backup-it.ps1 -OfflineSimulation

.EXAMPLE
  # Dump real (PowerShell del propietario; URL IT en portapapeles)
  $env:DRINKQUEST_IT_BACKUP_AUTHORIZED='1'
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e9-6-backup-it.ps1 -ExecuteBackup
#>
param(
  [switch]$ExecuteBackup,
  [switch]$OfflineSimulation,
  [switch]$KeepClipboard,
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
$PreflightProfile = 'E9'

function Write-Info([string]$Msg) { Write-Host "[e9.6-backup] $Msg" }

Write-Info 'reuse=fase6-3-7e2-2-run-backup-it.ps1'
Write-Info "preflight_profile=$PreflightProfile (baseline=60 pending=e93,e94)"
Write-Info "expected_host=$PinnedHost"
Write-Info "expected_database=$PinnedDb"
Write-Info "expected_user=$PinnedUser"
Write-Info 'prod_destinations_rejected_by_e2_2_guards=1'
Write-Info 'local_postgres_not_started=1'
Write-Info 'restore_not_performed_during_backup=1'
Write-Info 'credentials_not_printed=1'

if (-not $OutDir) {
  $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
  $OutDir = Join-Path $VesperRoot "backups\fase6-3-7e9-6-pg-it-$stamp"
}
Write-Info "out_dir=$OutDir"

$runner = Join-Path $ToolsDir 'fase6-3-7e2-2-run-backup-it.ps1'
if (-not (Test-Path -LiteralPath $runner)) { throw 'e2_2_run_backup_missing' }

# Propagar perfil al proceso hijo (además del parámetro explícito).
$env:DRINKQUEST_IT_PREFLIGHT_PROFILE = $PreflightProfile

$argList = @(
  '-NoProfile',
  '-ExecutionPolicy', 'Bypass',
  '-File', $runner,
  '-OutDir', $OutDir,
  '-PreflightProfile', $PreflightProfile
)
if ($OfflineSimulation) { $argList += '-OfflineSimulation' }
if ($ExecuteBackup) { $argList += '-ExecuteBackup' }
if ($KeepClipboard) { $argList += '-KeepClipboard' }

try {
  & powershell.exe @argList
  $code = [int]$LASTEXITCODE
  if ($code -ne 0) { throw "e9_6_backup_failed code=$code" }
  Write-Info 'E9_6_BACKUP_WRAPPER=DONE'
  exit 0
}
finally {
  Remove-Item Env:DRINKQUEST_IT_PREFLIGHT_PROFILE -ErrorAction SilentlyContinue
}
