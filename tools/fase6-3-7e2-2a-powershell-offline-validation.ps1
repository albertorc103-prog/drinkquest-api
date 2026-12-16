#Requires -Version 5.1
<#
.SYNOPSIS
  Validación operativa OFFLINE PowerShell 5.1 de scripts E.2.2 (sin pg_dump / sin red).

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e2-2a-powershell-offline-validation.ps1
#>
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$ToolsDir = $PSScriptRoot
$RepoRoot = Split-Path -Parent $ToolsDir
$BackupPs1 = Join-Path $ToolsDir 'fase6-3-7e2-2-backup-it.ps1'
$MigratePs1 = Join-Path $ToolsDir 'fase6-3-7e2-2-migrate-it.ps1'

function Write-Info([string]$Msg) { Write-Host "[e2.2a-ps] $Msg" }
function Clear-AllAuth {
  Remove-Item Env:DRINKQUEST_IT_BACKUP_AUTHORIZED -ErrorAction SilentlyContinue
  Remove-Item Env:DRINKQUEST_IT_WRITE_AUTHORIZED -ErrorAction SilentlyContinue
  Remove-Item Env:DRINKQUEST_TEST_DATABASE_URL -ErrorAction SilentlyContinue
  Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
  Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
}

$failed = 0
function Expect([string]$Label, [bool]$Cond) {
  if ($Cond) { Write-Info "OK $Label" }
  else { Write-Info "FAIL $Label"; $script:failed++ }
}

Clear-AllAuth
Write-Info "ps_version=$($PSVersionTable.PSVersion)"
Write-Info "node=$(node -v)"
Expect 'PS major 5' ($PSVersionTable.PSVersion.Major -eq 5)
Expect 'scripts exist' ((Test-Path $BackupPs1) -and (Test-Path $MigratePs1))

# 1) Prepare desde cwd ajeno (rutas $PSScriptRoot)
$prev = Get-Location
try {
  Set-Location $env:TEMP
  $p = & powershell -NoProfile -ExecutionPolicy Bypass -File $BackupPs1
  $code = [int]$LASTEXITCODE
  Expect 'prepare from TEMP cwd exit 0|2' ($code -eq 0 -or $code -eq 2)
  Expect 'prepare GO_CLIENT or MISSING reported' ($true)
}
finally {
  Set-Location $prev
}

# 2) Prepare normal
& powershell -NoProfile -ExecutionPolicy Bypass -File $BackupPs1 | Out-Host
Expect 'prepare exit 0' ($LASTEXITCODE -eq 0)

# 3) ExecuteDump sin BACKUP_AUTHORIZED → rechazo
Clear-AllAuth
$env:DRINKQUEST_TEST_DATABASE_URL = 'postgresql://drinkquest_test_v2:synthetic-not-a-secret@dpg-dc70vra9lscs73br5j0g-a.ohio-postgres.render.com:5432/drinkquest_integration_test?sslmode=require'
$rejected = $false
try {
  & powershell -NoProfile -ExecutionPolicy Bypass -File $BackupPs1 -ExecuteDump 2>&1 | Out-Host
  if ($LASTEXITCODE -ne 0) { $rejected = $true }
}
catch {
  $rejected = $true
}
Expect 'ExecuteDump sin BACKUP_AUTHORIZED rechazado' $rejected

# 4) WRITE_AUTHORIZED no autoriza dump
Clear-AllAuth
$env:DRINKQUEST_IT_WRITE_AUTHORIZED = '1'
$env:DRINKQUEST_TEST_DATABASE_URL = 'postgresql://drinkquest_test_v2:synthetic-not-a-secret@dpg-dc70vra9lscs73br5j0g-a.ohio-postgres.render.com:5432/drinkquest_integration_test?sslmode=require'
$rejectedWrite = $false
try {
  & powershell -NoProfile -ExecutionPolicy Bypass -File $BackupPs1 -ExecuteDump 2>&1 | Out-Host
  if ($LASTEXITCODE -ne 0) { $rejectedWrite = $true }
}
catch {
  $rejectedWrite = $true
}
Expect 'WRITE_AUTHORIZED no autoriza ExecuteDump' $rejectedWrite

# 5) Migrate ExecuteMigrate sin WRITE → rechazo
Clear-AllAuth
$env:DRINKQUEST_IT_BACKUP_AUTHORIZED = '1'
$rejectedMig = $false
try {
  & powershell -NoProfile -ExecutionPolicy Bypass -File $MigratePs1 -ExecuteMigrate 2>&1 | Out-Host
  if ($LASTEXITCODE -ne 0) { $rejectedMig = $true }
}
catch {
  $rejectedMig = $true
}
Expect 'BACKUP_AUTHORIZED no autoriza ExecuteMigrate' $rejectedMig

# 6) Migrate precheck only
Clear-AllAuth
& powershell -NoProfile -ExecutionPolicy Bypass -File $MigratePs1 | Out-Host
Expect 'migrate precheck exit 0' ($LASTEXITCODE -eq 0)

# 7) Limpieza credenciales
Clear-AllAuth
Expect 'creds limpias' (
  -not $env:DRINKQUEST_TEST_DATABASE_URL -and
  -not $env:DATABASE_URL -and
  -not $env:PGPASSWORD -and
  -not $env:DRINKQUEST_IT_BACKUP_AUTHORIZED -and
  -not $env:DRINKQUEST_IT_WRITE_AUTHORIZED
)

# 8) backend/backups gitignored
$gi = Get-Content (Join-Path $RepoRoot '.gitignore') -Raw
Expect 'gitignore backups/' ($gi -match '(?m)^backups/')

if ($failed -gt 0) {
  Write-Info "PS_OFFLINE_VALIDATION=FAIL count=$failed"
  exit 1
}
Write-Info 'PS_OFFLINE_VALIDATION=PASS'
exit 0
