#Requires -Version 5.1
<#
.SYNOPSIS
  Runner completo Fase 6.2 — integración PostgreSQL temporal (drinkquest_integration_test).

.DESCRIPTION
  Ejecutar SOLO desde la sesión PowerShell del propietario donde ya existe
  $env:DRINKQUEST_TEST_DATABASE_URL. Detiene el proceso ante cualquier fallo.
  No imprime cadenas de conexión. No modifica .env ni configuración persistente de Windows.
  No toca producción / Stripe / Storage / correo reales.

.EXAMPLE
  Set-Location C:\Users\Beto\Documents\vesper\backend
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-2-run.ps1
#>

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$Script:RepoRoot = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path (Join-Path $Script:RepoRoot 'prisma\schema.prisma'))) {
  throw "No se encontró prisma/schema.prisma bajo $Script:RepoRoot"
}
Set-Location $Script:RepoRoot

$Script:LogPath = Join-Path $Script:RepoRoot 'docs\FASE6_2_IT_RUN_LOG.md'
$Script:HoldDir = $null
$Script:NewMigs = @(
  '20261130120000_user_account_hard_delete',
  '20261130140000_bar_account_hard_delete',
  '20261130160000_commercial_leads',
  '20261130210000_bar_deletion_assistance'
)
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
  # Aísla servicios externos: valores presentes en el proceso ganan sobre .env de Prisma.
  # No dejar claves vacías/ausentes o .env de producción podría reaparecer.
  $pairs = @{
    'NODE_ENV'                    = 'test'
    'MAIL_ENABLED'                = 'false'
    'STRIPE_CANCEL_ENABLED'       = 'false'
    'STRIPE_CANCEL_IMPLEMENTED'   = 'false'
    'BAR_HARD_DELETE_ALLOW_STRIPE_LINKED' = '0'
    'SKIP_DB_SEED'                = '0'
    'ACCOUNT_DELETION_IT'         = '1'
    'COMMERCIAL_LEADS_IT'         = '1'
    'REDIS_URL'                   = 'redis://127.0.0.1:6399'
    'BREVO_API_KEY'               = 'disabled-it'
    'SMTP_HOST'                   = '127.0.0.1'
    'SMTP_PORT'                   = '9'
    'SMTP_USER'                   = 'disabled-it'
    'SMTP_PASS'                   = 'disabled-it'
    'FCM_PROJECT_ID'              = 'disabled-it'
    'FIREBASE_CLIENT_EMAIL'       = 'disabled-it@example.test'
    'GOOGLE_APPLICATION_CREDENTIALS' = ''
    'MINIO_ENDPOINT'              = 'http://127.0.0.1:9'
    'MINIO_ACCESS_KEY'            = 'it-local-not-used'
    'MINIO_SECRET_KEY'            = 'it-local-not-used'
    'AWS_ACCESS_KEY_ID'           = 'it-local-not-used'
    'AWS_SECRET_ACCESS_KEY'       = 'it-local-not-used'
    'STRIPE_SECRET_KEY'           = 'sk_test_disabled_it'
    'STRIPE_WEBHOOK_SECRET'       = 'whsec_disabled_it'
    'SEED_ADMIN_EMAIL'            = 'it-admin@example.test'
    'SEED_ADMIN_PASSWORD'         = 'ItAdminPass123!'
    'SEED_ADMIN_RESET_PASSWORD'   = 'false'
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
  # Nunca heredar DATABASE_URL de producción: solo desde la IT.
  if (-not $env:DRINKQUEST_TEST_DATABASE_URL) {
    throw 'Falta DRINKQUEST_TEST_DATABASE_URL en esta sesión.'
  }
  if (-not $Script:StartedVars.ContainsKey('DATABASE_URL')) {
    $Script:StartedVars['DATABASE_URL'] = [Environment]::GetEnvironmentVariable('DATABASE_URL', 'Process')
  }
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
  # Preservar DRINKQUEST_TEST_DATABASE_URL (no la tocamos).
}

function Restore-HeldMigrations {
  if ($null -eq $Script:HoldDir) { return }
  if (-not (Test-Path $Script:HoldDir)) { return }
  $migRoot = Join-Path $Script:RepoRoot 'prisma\migrations'
  foreach ($m in $Script:NewMigs) {
    $src = Join-Path $Script:HoldDir $m
    $dst = Join-Path $migRoot $m
    if ((Test-Path $src) -and -not (Test-Path $dst)) {
      Move-Item -Path $src -Destination $dst
      Write-Host "[runner] restaurada migración $m"
    }
  }
}

function Assert-Identity([string]$Label) {
  Invoke-Native "identity:$Label" {
    node tools/verify-integration-database-identity.mjs
  }
  Invoke-Native "guard:$Label" {
    node tools/guard-integration-database.mjs
  }
}

# --- inicio ---
@"
# Fase 6.2 — log de ejecución IT

Inicio: $(Get-Date -Format 'u')
Rama: $(git rev-parse --abbrev-ref HEAD 2>$null)
HEAD: $(git rev-parse --short HEAD 2>$null)
Host esperado: dpg-dc70vra9lscs73br5j0g-a.ohio-postgres.render.com
Database esperada: drinkquest_integration_test

"@ | Set-Content -Path $Script:LogPath -Encoding UTF8

try {
  Set-IsolationEnv

  # 1) Identidad
  Assert-Identity 'preflight'

  # 2) Guard ya pinneado en tools (host exacto) — revalidado arriba.

  # 3) Migraciones históricas (apartar las 4 nuevas)
  $Script:HoldDir = Join-Path $env:TEMP ("dq-fase62-migs-" + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $Script:HoldDir | Out-Null
  $migRoot = Join-Path $Script:RepoRoot 'prisma\migrations'
  foreach ($m in $Script:NewMigs) {
    $src = Join-Path $migRoot $m
    if (-not (Test-Path $src)) { throw "Falta migración $m en el repo" }
    Move-Item -Path $src -Destination (Join-Path $Script:HoldDir $m)
  }
  Write-Stage 'hold-new-migrations' 'OK' ($Script:NewMigs -join ', ')

  Assert-Identity 'before-historical-migrate'
  Invoke-Native 'migrate-historical' {
    npx prisma migrate deploy
  }

  # 4) Esquema histórico
  $env:FASE62_SCHEMA_STAGE = 'historical'
  Invoke-Native 'schema-historical' {
    node tools/fase6-2-check-schema.mjs
  }

  # 5) Fixtures
  Assert-Identity 'before-fixtures'
  Invoke-Native 'fixtures' {
    node tools/fase6-2-fixtures.mjs
  }

  # 6) Restaurar y aplicar 4 migraciones nuevas (BOM check obligatorio)
  Restore-HeldMigrations
  Assert-Identity 'before-new-migrate'
  Invoke-Native 'bom-check-new-migrations' {
    node tools/check-new-migration-bom.mjs
  }
  Invoke-Native 'migrate-new-four' {
    $env:DATABASE_URL = $env:DRINKQUEST_TEST_DATABASE_URL
    npx prisma migrate deploy
  }

  # 7) Conservación + schema post_new
  $env:FASE62_SCHEMA_STAGE = 'post_new'
  Invoke-Native 'schema-post-new' {
    node tools/fase6-2-check-schema.mjs
  }
  Assert-Identity 'before-assert-fixtures'
  Invoke-Native 'assert-fixtures-intact' {
    node tools/fase6-2-assert-fixtures-intact.mjs
  }

  # 8) Seed ×2 (idempotente; mail off)
  Assert-Identity 'before-seed-1'
  Invoke-Native 'seed-1' {
    npm run seed
  }
  Assert-Identity 'before-seed-2'
  Invoke-Native 'seed-2' {
    npm run seed
  }

  # 9–10) Suites IT reales
  Assert-Identity 'before-it-jest'
  Invoke-Native 'jest-integration-pg' {
    npx jest --testPathPattern=account-deletion.integration --runInBand --no-coverage
  }

  # 11) Unitarias relacionadas
  Invoke-Native 'jest-unit-related' {
    npx jest --testPathPattern='account-deletion|bar-account-deletion|commercial-lead|subscription-cancellation|subscription-provider|storage-deletion|cors.util' --runInBand --no-coverage
  }

  # 12) validate / generate / build
  Invoke-Native 'prisma-validate' { npx prisma validate }
  Invoke-Native 'prisma-generate' { npx prisma generate }
  Invoke-Native 'nest-build' { npx nest build }

  Write-Stage 'FASE6_2_RUNNER' 'COMPLETED'
  Write-Host ""
  Write-Host "Runner Fase 6.2 COMPLETADO. Revisa docs\FASE6_2_IT_RUN_LOG.md" -ForegroundColor Green
  Write-Host "NO se declara la fase cerrada hasta revisión del agente con este log." -ForegroundColor Yellow
  exit 0
}
catch {
  Write-Stage 'FASE6_2_RUNNER' 'FAILED' $_.Exception.Message
  Write-Host "ERROR: $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}
finally {
  try { Restore-HeldMigrations } catch { Write-Host "warn restore migs: $_" }
  if ($Script:HoldDir -and (Test-Path $Script:HoldDir)) {
    try { Remove-Item -Recurse -Force $Script:HoldDir -ErrorAction SilentlyContinue } catch {}
  }
  Restore-SessionEnv
}
