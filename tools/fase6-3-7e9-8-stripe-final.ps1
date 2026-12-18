#Requires -Version 5.1
<#
.SYNOPSIS
  E.9.8 — Preparación del comando agrupado final Stripe Sandbox (sin execute real aquí).

.DESCRIPTION
  -Prepare: imprime secuencia exacta + corre guards offline.
  -Execute: orquesta health/SHA/credentials/GO_REVOKE gate/pausa webhook/runner/restore
            (requiere autorizaciones; no se invoca desde Cursor en E.9.8).
#>
param(
  [switch]$Prepare,
  [switch]$Execute
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
Set-Location 'C:\Users\Beto\Documents\vesper\backend'

$AuthorizedShaIt01 = 'e294a4d6d3d36ea701177827579c6195ca43e3fa'
$AuthorizedShaIt02 = '5fd345f7a9ca824104ff528b72a5535d0086dea9'
$It01 = @{ Name = 'drinkquest-api-integration-test-01'; Id = 'srv-dccos7brjlhs739od40g'; Health = 'https://drinkquest-api-integration-test-01.onrender.com/api/v1/health' }
$It02 = @{ Name = 'drinkquest-api-integration-test-02'; Id = 'srv-dcg06dks728c73eou7ug'; Health = 'https://drinkquest-api-integration-test-02.onrender.com/api/v1/health' }

function Write-Safe([string]$Message) { Write-Host "[e9.8-stripe-final] $Message" }

function Test-HasProp {
  param([Parameter(Mandatory = $true)]$Object, [Parameter(Mandatory = $true)][string]$Name)
  if ($null -eq $Object) { return $false }
  return [bool]($Object.PSObject.Properties.Name -contains $Name)
}

function Get-OptionalProp {
  param([Parameter(Mandatory = $true)]$Object, [Parameter(Mandatory = $true)][string]$Name, $Default = $null)
  if (-not (Test-HasProp -Object $Object -Name $Name)) { return $Default }
  return $Object.$Name
}

if (-not $Prepare -and -not $Execute) { throw 'Indique -Prepare o -Execute' }
if ($Prepare -and $Execute) { throw 'Prepare y Execute mutuamente excluyentes' }

if ($Prepare) {
  Write-Safe 'mode=stripe-final-prepare'
  Write-Safe "AUTHORIZED_SHA_IT01=$AuthorizedShaIt01"
  Write-Safe "AUTHORIZED_SHA_IT02=$AuthorizedShaIt02"
  Write-Safe 'DEPLOYS_REPEAT=0 MIGRATE_REPEAT=0 BACKUP_REPEAT=0'
  Write-Safe 'PROD_UNTOUCHED=1'
  Write-Safe 'HISTORICAL_LEGEND_PRESERVED=1'
  Write-Safe 'WEBHOOK_E9_ENABLE=manual_pause_only'
  Write-Safe 'PG_LEGACY_RESTORE=FORBIDDEN'
  Write-Safe 'SEQUENCE=1_sha_health,2_stripe_credentials,3_pg_revoke_confirmed,4_webhook_pause,5_execute_runner,6_restore,7_final_health'
  node .\tools\fase6-3-7e9-8-pg-session-check.mjs offline
  if ($LASTEXITCODE -ne 0) { throw 'pg_session_offline_failed' }
  node .\tools\fase6-3-7e9-stripe-prep.mjs
  if ($LASTEXITCODE -ne 0) { throw 'stripe_prep_offline_failed' }
  node .\tools\fase6-3-7e9-stripe-live-runner.mjs offline
  if ($LASTEXITCODE -ne 0) { throw 'live_runner_offline_failed' }
  Write-Safe 'GO_PREPARE=PASS'
  Write-Safe 'NEXT_OWNER=ver docs/FASE6_3_7E9_8_PG_ROTATION_AND_STRIPE_READINESS.md comando agrupado'
  exit 0
}

# ---------- EXECUTE (posterior; gated) ----------
Write-Safe 'mode=stripe-final-execute'
if ([string]$env:DRINKQUEST_IT_STRIPE_E9_FINAL_AUTHORIZED -ne '1') {
  throw 'stripe_final_not_authorized'
}
if ([string]::IsNullOrWhiteSpace($env:RENDER_API_KEY)) { throw 'RENDER_API_KEY ausente' }
if ([string]::IsNullOrWhiteSpace($env:DQ_IT_STRIPE_SECRET_KEY)) { throw 'DQ_IT_STRIPE_SECRET_KEY ausente' }

$headers = @{
  Authorization  = "Bearer $($env:RENDER_API_KEY)"
  Accept         = 'application/json'
  'Content-Type' = 'application/json'
}

function Get-Json($method, $uri, $body) {
  # E.9.10.1: splatting PS5.1-safe. Nunca enviar -Body en GET/HEAD ni Body vacio.
  $methodUpper = ([string]$method).Trim().ToUpperInvariant()
  $hasBody = $null -ne $body -and -not [string]::IsNullOrWhiteSpace([string]$body)
  if ($hasBody -and (@('GET', 'HEAD', 'DELETE') -contains $methodUpper)) {
    throw "http_body_forbidden_for_method method=$methodUpper"
  }
  $splat = @{
    Method          = $methodUpper
    Uri             = $uri
    Headers         = $headers
    UseBasicParsing = $true
  }
  if ($hasBody) { $splat['Body'] = $body }
  return (Invoke-WebRequest @splat).Content | ConvertFrom-Json
}

function Get-RenderDeploy($Object) {
  $inner = Get-OptionalProp -Object $Object -Name 'deploy' -Default $null
  if ($null -ne $inner) { return $inner }
  return $Object
}

function Get-LiveCommit([string]$ServiceId) {
  $list = Get-Json GET "https://api.render.com/v1/services/$ServiceId/deploys?limit=8" $null
  foreach ($row in @($list)) {
    $d = Get-RenderDeploy $row
    $st = [string](Get-OptionalProp -Object $d -Name 'status' -Default '')
    if ($st -eq 'live') {
      $c = Get-OptionalProp -Object $d -Name 'commit' -Default $null
      if ($null -eq $c) { continue }
      return [string](Get-OptionalProp -Object $c -Name 'id' -Default '')
    }
  }
  return ''
}

function Assert-Health([string]$Url, [string]$Label) {
  $h = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 90
  if ([int]$h.StatusCode -ne 200) { throw "${Label}_health_not_200" }
  $json = $h.Content | ConvertFrom-Json
  $svc = Get-OptionalProp -Object $json -Name 'services' -Default $null
  if ($null -eq $svc) { $svc = $json }
  foreach ($k in @('database', 'redis', 'auth')) {
    $v = [string](Get-OptionalProp -Object $svc -Name $k -Default '')
    if ($v -and $v -ne 'ok') { throw "${Label}_${k}_not_ok" }
  }
  Write-Safe "HEALTH $Label status=200"
}

try {
  Write-Safe 'STAGE=1_sha_health'
  $sha1 = Get-LiveCommit $It01.Id
  $sha2 = Get-LiveCommit $It02.Id
  Write-Safe "LIVE_SHA it01=$sha1"
  Write-Safe "LIVE_SHA it02=$sha2"
  if ($sha1 -ne $AuthorizedShaIt01) { throw 'it01_sha_mismatch' }
  if ($sha2 -ne $AuthorizedShaIt02) { throw 'it02_sha_mismatch' }
  Assert-Health $It01.Health 'it01'
  Assert-Health $It02.Health 'it02'
  Write-Safe 'STAGE=1 GO=PASS'

  Write-Safe 'STAGE=2_stripe_credentials'
  $env:DRINKQUEST_IT_STRIPE_E9_CREDENTIALS_CHECK = '1'
  $env:DRINKQUEST_IT_STRIPE_E9_REQUIRE_WEBHOOK_DISABLED = '1'
  $env:STRIPE_SECRET_KEY = $env:DQ_IT_STRIPE_SECRET_KEY
  if (-not [string]::IsNullOrWhiteSpace($env:DQ_IT_STRIPE_WEBHOOK_SECRET)) {
    $env:STRIPE_WEBHOOK_SECRET = $env:DQ_IT_STRIPE_WEBHOOK_SECRET
  }
  node .\tools\fase6-3-7e9-stripe-credentials.mjs check
  if ($LASTEXITCODE -ne 0) { throw 'credentials_check_failed' }
  Remove-Item Env:STRIPE_SECRET_KEY -ErrorAction SilentlyContinue
  Remove-Item Env:STRIPE_WEBHOOK_SECRET -ErrorAction SilentlyContinue
  Remove-Item Env:DRINKQUEST_IT_STRIPE_E9_CREDENTIALS_CHECK -ErrorAction SilentlyContinue
  Remove-Item Env:DRINKQUEST_IT_STRIPE_E9_REQUIRE_WEBHOOK_DISABLED -ErrorAction SilentlyContinue
  Write-Safe 'STAGE=2 GO=PASS'

  Write-Safe 'STAGE=3_pg_revoke_confirmed'
  if ([string]$env:DRINKQUEST_IT_PG_REVOKE_CONFIRMED -ne '1') {
    throw 'pg_revoke_not_confirmed (set DRINKQUEST_IT_PG_REVOKE_CONFIRMED=1 tras DELETE credentials exitoso)'
  }
  Write-Safe 'PG_REVOKE_CONFIRMED=1'
  Write-Safe 'STAGE=3 GO=PASS'

  Write-Safe 'STAGE=4_webhook_pause'
  Write-Safe 'MANUAL: habilitar SOLO webhook E9 we_1UnKJO3bZf7cqrTsyCD5SQdC'
  Write-Safe 'MANUAL: Sandbox→prod webhook debe permanecer DISABLED'
  Write-Host 'Presione Enter tras habilitar webhook E9...'
  [void][System.Console]::ReadLine()
  Write-Safe 'STAGE=4 GO=PASS'

  Write-Safe 'STAGE=5_execute_runner'
  $env:DRINKQUEST_IT_STRIPE_E9_AUTHORIZED = '1'
  $env:DRINKQUEST_IT_STRIPE_E9_EXECUTE = '1'
  $env:DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED = '1'
  if ([string]::IsNullOrWhiteSpace($env:DRINKQUEST_IT_STRIPE_E9_CLEANUP)) {
    $env:DRINKQUEST_IT_STRIPE_E9_CLEANUP = '1'
  }
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e9-stripe-automate.ps1 -Mode execute
  if ($LASTEXITCODE -ne 0) { throw 'stripe_execute_failed' }
  Write-Safe 'STAGE=5 GO=PASS'

  Write-Safe 'STAGE=6_restore'
  $env:DRINKQUEST_IT_STRIPE_E9_RESTORE = '1'
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e9-stripe-automate.ps1 -Mode restore-resume
  if ($LASTEXITCODE -ne 0) { throw 'restore_failed' }
  Write-Safe 'STAGE=6 GO=PASS'

  Write-Safe 'STAGE=7_final_health'
  Assert-Health $It01.Health 'it01_final'
  Assert-Health $It02.Health 'it02_final'
  if ((Get-LiveCommit $It01.Id) -ne $AuthorizedShaIt01) { throw 'it01_sha_drift_final' }
  if ((Get-LiveCommit $It02.Id) -ne $AuthorizedShaIt02) { throw 'it02_sha_drift_final' }
  Write-Safe 'STAGE=7 GO=PASS'

  Write-Safe 'E9_8_STRIPE_FINAL=DONE'
}
catch {
  Write-Safe ("FAIL: " + $_.Exception.Message)
  throw
}
finally {
  foreach ($n in @(
    'DRINKQUEST_IT_STRIPE_E9_FINAL_AUTHORIZED',
    'DRINKQUEST_IT_STRIPE_E9_AUTHORIZED',
    'DRINKQUEST_IT_STRIPE_E9_EXECUTE',
    'DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED',
    'DRINKQUEST_IT_STRIPE_E9_RESTORE',
    'DRINKQUEST_IT_STRIPE_E9_CREDENTIALS_CHECK',
    'STRIPE_SECRET_KEY',
    'STRIPE_WEBHOOK_SECRET'
  )) {
    Remove-Item "Env:$n" -ErrorAction SilentlyContinue
  }
  Write-Safe 'finally: auth_cleared secrets_not_printed=1'
}
