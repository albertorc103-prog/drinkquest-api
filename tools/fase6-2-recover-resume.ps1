#Requires -Version 5.1
<#
.SYNOPSIS
  Fase 6.2.1 — recupera migración fallida por BOM y reanuda desde migrate-new-four.

.DESCRIPTION
  NO reinicializa la base. NO vuelve a aplicar las 54 históricas. NO duplica fixtures.
  Requiere $env:DRINKQUEST_TEST_DATABASE_URL en la sesión del propietario.

.EXAMPLE
  Set-Location C:\Users\Beto\Documents\vesper\backend
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-2-recover-resume.ps1
#>

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$Script:RepoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $Script:RepoRoot

$Script:LogPath = Join-Path $Script:RepoRoot 'docs\FASE6_2_IT_RUN_LOG.md'
$Script:FailedMig = '20261130120000_user_account_hard_delete'
$Script:StartedVars = @{}

function Write-Stage([string]$Name, [string]$Status, [string]$Detail = '') {
  $line = "- [{0}] **{1}**: {2} {3}" -f (Get-Date -Format 'u'), $Name, $Status, $Detail
  Add-Content -Path $Script:LogPath -Value $line -Encoding UTF8
  Write-Host $line
}

function Assert-ExitCode([string]$Label) {
  if ($null -eq $LASTEXITCODE) { return }
  if ($LASTEXITCODE -ne 0) {
    Write-Stage $Label 'FAIL' ("exit=$LASTEXITCODE")
    throw "Fallo en etapa: $Label (exit=$LASTEXITCODE)"
  }
}

function Invoke-Native([string]$Label, [scriptblock]$Block) {
  Write-Host ""
  Write-Host "=== $Label ===" -ForegroundColor Cyan
  & $Block
  Assert-ExitCode $Label
  Write-Stage $Label 'OK'
}

function Set-IsolationEnv {
  $pairs = @{
    'NODE_ENV'                  = 'test'
    'MAIL_ENABLED'              = 'false'
    'STRIPE_CANCEL_ENABLED'     = 'false'
    'STRIPE_CANCEL_IMPLEMENTED' = 'false'
    'BAR_HARD_DELETE_ALLOW_STRIPE_LINKED' = '0'
    'ACCOUNT_DELETION_IT'       = '1'
    'COMMERCIAL_LEADS_IT'       = '1'
    'REDIS_URL'                 = 'redis://127.0.0.1:6399'
    'BREVO_API_KEY'             = 'disabled-it'
    'SMTP_HOST'                 = '127.0.0.1'
    'SMTP_PORT'                 = '9'
    'SMTP_USER'                 = 'disabled-it'
    'SMTP_PASS'                 = 'disabled-it'
    'FCM_PROJECT_ID'            = 'disabled-it'
    'FIREBASE_CLIENT_EMAIL'     = 'disabled-it@example.test'
    'GOOGLE_APPLICATION_CREDENTIALS' = ''
    'MINIO_ENDPOINT'            = 'http://127.0.0.1:9'
    'MINIO_ACCESS_KEY'          = 'it-local-not-used'
    'MINIO_SECRET_KEY'          = 'it-local-not-used'
    'AWS_ACCESS_KEY_ID'         = 'it-local-not-used'
    'AWS_SECRET_ACCESS_KEY'     = 'it-local-not-used'
    'STRIPE_SECRET_KEY'         = 'sk_test_disabled_it'
    'STRIPE_WEBHOOK_SECRET'     = 'whsec_disabled_it'
    'SEED_ADMIN_EMAIL'          = 'it-admin@example.test'
    'SEED_ADMIN_PASSWORD'       = 'ItAdminPass123!'
    'SEED_ADMIN_RESET_PASSWORD' = 'false'
    'DRINKQUEST_IT_EXPECTED_HOST' = 'dpg-dc70vra9lscs73br5j0g-a.ohio-postgres.render.com'
    'DRINKQUEST_IT_EXPECTED_DATABASE' = 'drinkquest_integration_test'
    'DRINKQUEST_IT_EXPECTED_USER' = 'drinkquest_test'
  }
  foreach ($k in $pairs.Keys) {
    if (-not $Script:StartedVars.ContainsKey($k)) {
      $Script:StartedVars[$k] = [Environment]::GetEnvironmentVariable($k, 'Process')
    }
    Set-Item -Path "Env:$k" -Value $pairs[$k]
  }
  if (-not $env:DRINKQUEST_TEST_DATABASE_URL) {
    throw 'Falta DRINKQUEST_TEST_DATABASE_URL'
  }
  if (-not $Script:StartedVars.ContainsKey('DATABASE_URL')) {
    $Script:StartedVars['DATABASE_URL'] = [Environment]::GetEnvironmentVariable('DATABASE_URL', 'Process')
  }
  # Forzar IT DESPUÉS de cualquier carga potencial de .env en procesos hijos:
  # Prisma respeta variables ya presentes en el entorno sobre .env.
  $env:DATABASE_URL = $env:DRINKQUEST_TEST_DATABASE_URL
}

function Restore-SessionEnv {
  foreach ($k in $Script:StartedVars.Keys) {
    $prev = $Script:StartedVars[$k]
    if ($null -eq $prev -or $prev -eq '') {
      Remove-Item -Path "Env:$k" -ErrorAction SilentlyContinue
    } else {
      Set-Item -Path "Env:$k" -Value $prev
    }
  }
}

function Assert-Identity([string]$Label) {
  # Reafirmar DATABASE_URL IT antes de cada escritura
  $env:DATABASE_URL = $env:DRINKQUEST_TEST_DATABASE_URL
  Invoke-Native "identity:$Label" { node tools/verify-integration-database-identity.mjs }
  Invoke-Native "guard:$Label" { node tools/guard-integration-database.mjs }
}

Add-Content -Path $Script:LogPath -Value "`n## Recuperación 6.2.1 — $(Get-Date -Format 'u')`n" -Encoding UTF8

try {
  Set-IsolationEnv
  Assert-Identity 'recover-preflight'

  Invoke-Native 'bom-check-new-migrations' {
    node tools/check-new-migration-bom.mjs
  }

  Assert-Identity 'before-inspect-failed'
  Invoke-Native 'inspect-failed-migration' {
    node tools/fase6-2-inspect-failed-migration.mjs
  }

  Assert-Identity 'before-resolve-rolled-back'
  Invoke-Native 'prisma-resolve-rolled-back' {
    npx prisma migrate resolve --rolled-back $Script:FailedMig
  }

  Assert-Identity 'before-migrate-new-four'
  Invoke-Native 'bom-check-before-deploy' {
    node tools/check-new-migration-bom.mjs
  }
  Invoke-Native 'migrate-new-four' {
    $env:DATABASE_URL = $env:DRINKQUEST_TEST_DATABASE_URL
    npx prisma migrate deploy
  }

  $env:FASE62_SCHEMA_STAGE = 'post_new'
  Invoke-Native 'schema-post-new' {
    node tools/fase6-2-check-schema.mjs
  }

  Assert-Identity 'before-assert-fixtures'
  Invoke-Native 'assert-fixtures-intact' {
    node tools/fase6-2-assert-fixtures-intact.mjs
  }

  Assert-Identity 'before-seed-1'
  Invoke-Native 'seed-1' {
    $env:DATABASE_URL = $env:DRINKQUEST_TEST_DATABASE_URL
    $env:MAIL_ENABLED = 'false'
    npm run seed
  }
  Assert-Identity 'before-seed-2'
  Invoke-Native 'seed-2' {
    $env:DATABASE_URL = $env:DRINKQUEST_TEST_DATABASE_URL
    $env:MAIL_ENABLED = 'false'
    npm run seed
  }

  Assert-Identity 'before-it-jest'
  Invoke-Native 'jest-integration-pg' {
    $env:DATABASE_URL = $env:DRINKQUEST_TEST_DATABASE_URL
    npx jest --testPathPattern=account-deletion.integration --runInBand --no-coverage
  }

  Invoke-Native 'jest-unit-related' {
    npx jest --testPathPattern='account-deletion|bar-account-deletion|commercial-lead|subscription-cancellation|subscription-provider|storage-deletion|cors.util' --runInBand --no-coverage
  }

  Invoke-Native 'prisma-validate' { npx prisma validate }
  Invoke-Native 'prisma-generate' { npx prisma generate }
  Invoke-Native 'nest-build' { npx nest build }

  Write-Stage 'FASE6_2_1_RECOVER_RESUME' 'COMPLETED'
  Write-Host "Recuperación + reanudación COMPLETADA. Revisa docs\FASE6_2_IT_RUN_LOG.md" -ForegroundColor Green
  exit 0
}
catch {
  Write-Stage 'FASE6_2_1_RECOVER_RESUME' 'FAILED' $_.Exception.Message
  Write-Host "ERROR: $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}
finally {
  Restore-SessionEnv
}
