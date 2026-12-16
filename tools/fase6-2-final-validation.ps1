#Requires -Version 5.1
<#
.SYNOPSIS
  Fase 6.2.3 — validación final desde estado post-migraciones (58 aplicadas).

.DESCRIPTION
  No ejecuta migrate resolve, no reaplica históricas, no usa fase6-2-run.ps1 completo.
  Requiere $env:DRINKQUEST_TEST_DATABASE_URL.

.EXAMPLE
  Set-Location C:\Users\Beto\Documents\vesper\backend
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-2-final-validation.ps1
#>

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$RepoRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $RepoRoot
$LogPath = Join-Path $RepoRoot 'docs\FASE6_2_IT_RUN_LOG.md'
$ReportPath = Join-Path $RepoRoot 'docs\FASE6_2_POSTGRES_INTEGRATION.md'
$StartedVars = @{}

function Write-Stage {
  param([string]$Name, [string]$Status, [string]$Detail = '')
  $line = "- [{0}] **{1}**: {2} {3}" -f (Get-Date -Format 'u'), $Name, $Status, $Detail
  Add-Content -LiteralPath $LogPath -Value $line -Encoding UTF8
  Write-Host $line
}

function Assert-ExitCode([string]$Label) {
  if ($null -eq $LASTEXITCODE) { return }
  if ($LASTEXITCODE -ne 0) {
    Write-Stage $Label 'FAIL' ("exit=$LASTEXITCODE")
    throw "Fallo: $Label"
  }
}

function Invoke-Native {
  param([string]$Label, [scriptblock]$Block)
  Write-Host ""
  Write-Host "=== $Label ===" -ForegroundColor Cyan
  & $Block
  Assert-ExitCode $Label
  Write-Stage $Label 'OK'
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
    'SEED_ADMIN_EMAIL' = 'it-admin@example.test'
    'SEED_ADMIN_PASSWORD' = 'ItAdminPass123!'
    'SEED_ADMIN_RESET_PASSWORD' = 'false'
    'DRINKQUEST_IT_EXPECTED_HOST' = 'dpg-dc70vra9lscs73br5j0g-a.ohio-postgres.render.com'
    'DRINKQUEST_IT_EXPECTED_DATABASE' = 'drinkquest_integration_test'
    'DRINKQUEST_IT_EXPECTED_USER' = 'drinkquest_test_v2'
  }
  foreach ($k in $pairs.Keys) {
    if (-not $StartedVars.ContainsKey($k)) {
      $StartedVars[$k] = [Environment]::GetEnvironmentVariable($k, 'Process')
    }
    Set-Item -Path "Env:$k" -Value $pairs[$k]
  }
  if (-not $env:DRINKQUEST_TEST_DATABASE_URL) { throw 'Falta DRINKQUEST_TEST_DATABASE_URL' }
  if (-not $StartedVars.ContainsKey('DATABASE_URL')) {
    $StartedVars['DATABASE_URL'] = [Environment]::GetEnvironmentVariable('DATABASE_URL', 'Process')
  }
  $env:DATABASE_URL = $env:DRINKQUEST_TEST_DATABASE_URL
}

function Restore-SessionEnv {
  foreach ($k in @($StartedVars.Keys)) {
    $prev = $StartedVars[$k]
    if ($null -eq $prev -or $prev -eq '') {
      Remove-Item -Path "Env:$k" -ErrorAction SilentlyContinue
    } else {
      Set-Item -Path "Env:$k" -Value $prev
    }
  }
}

Add-Content -LiteralPath $LogPath -Value "`n## Validación final 6.2.3 — $(Get-Date -Format 'u')`n" -Encoding UTF8

try {
  Set-IsolationEnv

  $env:ACCOUNT_DELETION_IT = '1'
  $env:COMMERCIAL_LEADS_IT = '1'
  $env:DATABASE_URL = $env:DRINKQUEST_TEST_DATABASE_URL

  Invoke-Native 'identity' { node tools/verify-integration-database-identity.mjs }
  Invoke-Native 'guard' { node tools/guard-integration-database.mjs }
  Invoke-Native 'migrate-status-cli' {
    $env:DATABASE_URL = $env:DRINKQUEST_TEST_DATABASE_URL
    npx prisma migrate status
  }
  Invoke-Native 'migrate-status-assert' { node tools/fase6-2-check-migrate-status.mjs }

  Invoke-Native 'seed-safety-before' { node tools/fase6-2-seed-safety.mjs }
  Invoke-Native 'seed-conservation-run' {
    $env:DATABASE_URL = $env:DRINKQUEST_TEST_DATABASE_URL
    $env:MAIL_ENABLED = 'false'
    $env:SEED_ADMIN_RESET_PASSWORD = 'false'
    npm run seed
  }
  Invoke-Native 'seed-safety-after' { node tools/fase6-2-seed-safety.mjs --after }

  $env:ACCOUNT_DELETION_IT = '1'
  $env:COMMERCIAL_LEADS_IT = '1'
  Invoke-Native 'jest-integration-1' {
    $env:DATABASE_URL = $env:DRINKQUEST_TEST_DATABASE_URL
    $env:ACCOUNT_DELETION_IT = '1'
    $env:COMMERCIAL_LEADS_IT = '1'
    node .\node_modules\jest\bin\jest.js --testPathPattern=account-deletion.integration --runInBand --no-coverage
  }
  Invoke-Native 'jest-integration-2-repeat' {
    $env:DATABASE_URL = $env:DRINKQUEST_TEST_DATABASE_URL
    $env:ACCOUNT_DELETION_IT = '1'
    $env:COMMERCIAL_LEADS_IT = '1'
    node .\node_modules\jest\bin\jest.js --testPathPattern=account-deletion.integration --runInBand --no-coverage
  }

  Invoke-Native 'jest-unit-related' {
    $env:ACCOUNT_DELETION_IT = '0'
    $env:COMMERCIAL_LEADS_IT = '0'
    node tools/jest-unit-related.mjs
  }

  Invoke-Native 'prisma-validate' { npx prisma validate }
  Invoke-Native 'prisma-generate' { npx prisma generate }
  Invoke-Native 'nest-build' { npx nest build }
  Invoke-Native 'build-seed-artifacts' { npm run build:seed }
  Invoke-Native 'render-artifacts-check' {
    if (-not (Test-Path 'dist\main.js')) { throw 'falta dist/main.js' }
    if (-not (Test-Path 'dist-seed\prisma\seed.js')) { throw 'falta dist-seed/prisma/seed.js' }
    Write-Host 'artifacts OK: dist/main.js + dist-seed/prisma/seed.js'
  }

  Write-Stage 'FASE6_2_3_FINAL_VALIDATION' 'COMPLETED'
  @"

## Resultado validación final 6.2.3

- Log: docs/FASE6_2_IT_RUN_LOG.md
- Fecha: $(Get-Date -Format 'u')
- Estado runner: COMPLETED
- Pendiente: consolidar en este archivo tras revisión del agente.

"@ | Add-Content -LiteralPath $ReportPath -Encoding UTF8

  Write-Host "Validación final COMPLETADA." -ForegroundColor Green
  exit 0
}
catch {
  Write-Stage 'FASE6_2_3_FINAL_VALIDATION' 'FAILED' $_.Exception.Message
  Write-Host "ERROR: $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}
finally {
  Restore-SessionEnv
}
