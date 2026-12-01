#Requires -Version 5.1
<#
.SYNOPSIS
  Fase 6.2.1/6.2.2 — recupera migración fallida por BOM y reanuda desde migrate-new-four.

.DESCRIPTION
  NO reinicializa la base. NO vuelve a aplicar las 54 históricas. NO duplica fixtures.
  Requiere $env:DRINKQUEST_TEST_DATABASE_URL en la sesión del propietario.

  Nota 6.2.2: no usar $Script:FailedMig dentro de scriptblocks bajo StrictMode;
  el nombre de migración se pasa como parámetro explícito a Invoke-Native.

.EXAMPLE
  Set-Location C:\Users\Beto\Documents\vesper\backend
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-2-recover-resume.ps1
#>

[CmdletBinding()]
param(
  # Identificador exacto de la migración fallida (P3018 / BOM).
  [Parameter()]
  [ValidateNotNullOrEmpty()]
  [string]$FailedMigrationName = '20261130120000_user_account_hard_delete'
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$RepoRoot = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path (Join-Path $RepoRoot 'prisma\schema.prisma'))) {
  throw "No se encontró prisma/schema.prisma bajo $RepoRoot"
}
Set-Location -LiteralPath $RepoRoot

$LogPath = Join-Path $RepoRoot 'docs\FASE6_2_IT_RUN_LOG.md'
$StartedVars = @{}

# Constante local (ámbito script/file) — no depender de $Script: dentro de scriptblocks.
$FailedMigrationId = $FailedMigrationName
if ($FailedMigrationId -ne '20261130120000_user_account_hard_delete') {
  throw "FailedMigrationName inesperado: $FailedMigrationId"
}

function Write-Stage {
  param(
    [Parameter(Mandatory)][string]$Name,
    [Parameter(Mandatory)][string]$Status,
    [string]$Detail = ''
  )
  $line = "- [{0}] **{1}**: {2} {3}" -f (Get-Date -Format 'u'), $Name, $Status, $Detail
  Add-Content -LiteralPath $LogPath -Value $line -Encoding UTF8
  Write-Host $line
}

function Assert-ExitCode {
  param([Parameter(Mandatory)][string]$Label)
  if ($null -eq $LASTEXITCODE) { return }
  if ($LASTEXITCODE -ne 0) {
    Write-Stage -Name $Label -Status 'FAIL' -Detail ("exit=$LASTEXITCODE")
    throw "Fallo en etapa: $Label (exit=$LASTEXITCODE)"
  }
}

function Invoke-Native {
  param(
    [Parameter(Mandatory)][string]$Label,
    [Parameter(Mandatory)][scriptblock]$Block,
    [Parameter()][object[]]$ArgumentList = @()
  )
  Write-Host ""
  Write-Host "=== $Label ===" -ForegroundColor Cyan
  if ($ArgumentList.Count -gt 0) {
    & $Block @ArgumentList
  } else {
    & $Block
  }
  Assert-ExitCode -Label $Label
  Write-Stage -Name $Label -Status 'OK'
}

function Set-IsolationEnv {
  param(
    [Parameter(Mandatory)][hashtable]$StateBag
  )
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
    if (-not $StateBag.ContainsKey($k)) {
      $StateBag[$k] = [Environment]::GetEnvironmentVariable($k, 'Process')
    }
    Set-Item -Path "Env:$k" -Value $pairs[$k]
  }
  if (-not $env:DRINKQUEST_TEST_DATABASE_URL) {
    throw 'Falta DRINKQUEST_TEST_DATABASE_URL'
  }
  if (-not $StateBag.ContainsKey('DATABASE_URL')) {
    $StateBag['DATABASE_URL'] = [Environment]::GetEnvironmentVariable('DATABASE_URL', 'Process')
  }
  # Prisma: variables ya presentes en el proceso ganan sobre .env.
  $env:DATABASE_URL = $env:DRINKQUEST_TEST_DATABASE_URL
}

function Restore-SessionEnv {
  param(
    [Parameter(Mandatory)][hashtable]$StateBag
  )
  foreach ($k in @($StateBag.Keys)) {
    $prev = $StateBag[$k]
    if ($null -eq $prev -or $prev -eq '') {
      Remove-Item -Path "Env:$k" -ErrorAction SilentlyContinue
    } else {
      Set-Item -Path "Env:$k" -Value $prev
    }
  }
}

function Assert-Identity {
  param([Parameter(Mandatory)][string]$Label)
  $env:DATABASE_URL = $env:DRINKQUEST_TEST_DATABASE_URL
  Invoke-Native -Label "identity:$Label" -Block {
    node tools/verify-integration-database-identity.mjs
  }
  Invoke-Native -Label "guard:$Label" -Block {
    node tools/guard-integration-database.mjs
  }
}

Add-Content -LiteralPath $LogPath -Value "`n## Recuperación 6.2.2 — $(Get-Date -Format 'u')`n" -Encoding UTF8
Write-Stage -Name 'failed-migration-id' -Status 'SET' -Detail $FailedMigrationId

try {
  Set-IsolationEnv -StateBag $StartedVars
  Assert-Identity -Label 'recover-preflight'

  Invoke-Native -Label 'bom-check-new-migrations' -Block {
    node tools/check-new-migration-bom.mjs
  }

  Assert-Identity -Label 'before-inspect-failed'
  Invoke-Native -Label 'inspect-failed-migration' -Block {
    node tools/fase6-2-inspect-failed-migration.mjs
  }

  Assert-Identity -Label 'before-resolve-rolled-back'
  # Parámetro explícito: evita $Script:Var dentro del scriptblock (StrictMode PS 5.1).
  Invoke-Native -Label 'prisma-resolve-rolled-back' -ArgumentList @($FailedMigrationId) -Block {
    param(
      [Parameter(Mandatory)]
      [ValidateNotNullOrEmpty()]
      [string]$MigrationName
    )
    if ($MigrationName -ne '20261130120000_user_account_hard_delete') {
      throw "MigrationName inválido: $MigrationName"
    }
    $env:DATABASE_URL = $env:DRINKQUEST_TEST_DATABASE_URL
    npx prisma migrate resolve --rolled-back $MigrationName
  }

  Assert-Identity -Label 'before-migrate-new-four'
  Invoke-Native -Label 'bom-check-before-deploy' -Block {
    node tools/check-new-migration-bom.mjs
  }
  Invoke-Native -Label 'migrate-new-four' -Block {
    $env:DATABASE_URL = $env:DRINKQUEST_TEST_DATABASE_URL
    npx prisma migrate deploy
  }

  $env:FASE62_SCHEMA_STAGE = 'post_new'
  Invoke-Native -Label 'schema-post-new' -Block {
    node tools/fase6-2-check-schema.mjs
  }

  Assert-Identity -Label 'before-assert-fixtures'
  Invoke-Native -Label 'assert-fixtures-intact' -Block {
    node tools/fase6-2-assert-fixtures-intact.mjs
  }

  Assert-Identity -Label 'before-seed-1'
  Invoke-Native -Label 'seed-1' -Block {
    $env:DATABASE_URL = $env:DRINKQUEST_TEST_DATABASE_URL
    $env:MAIL_ENABLED = 'false'
    npm run seed
  }
  Assert-Identity -Label 'before-seed-2'
  Invoke-Native -Label 'seed-2' -Block {
    $env:DATABASE_URL = $env:DRINKQUEST_TEST_DATABASE_URL
    $env:MAIL_ENABLED = 'false'
    npm run seed
  }

  Assert-Identity -Label 'before-it-jest'
  Invoke-Native -Label 'jest-integration-pg' -Block {
    $env:DATABASE_URL = $env:DRINKQUEST_TEST_DATABASE_URL
    npx jest --testPathPattern=account-deletion.integration --runInBand --no-coverage
  }

  Invoke-Native -Label 'jest-unit-related' -Block {
    npx jest --testPathPattern='account-deletion|bar-account-deletion|commercial-lead|subscription-cancellation|subscription-provider|storage-deletion|cors.util' --runInBand --no-coverage
  }

  Invoke-Native -Label 'prisma-validate' -Block { npx prisma validate }
  Invoke-Native -Label 'prisma-generate' -Block { npx prisma generate }
  Invoke-Native -Label 'nest-build' -Block { npx nest build }

  Write-Stage -Name 'FASE6_2_2_RECOVER_RESUME' -Status 'COMPLETED'
  Write-Host "Recuperación + reanudación COMPLETADA. Revisa docs\FASE6_2_IT_RUN_LOG.md" -ForegroundColor Green
  exit 0
}
catch {
  Write-Stage -Name 'FASE6_2_2_RECOVER_RESUME' -Status 'FAILED' -Detail $_.Exception.Message
  Write-Host "ERROR: $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}
finally {
  Restore-SessionEnv -StateBag $StartedVars
}
