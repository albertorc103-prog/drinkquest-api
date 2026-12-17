#Requires -Version 5.1
<#
.SYNOPSIS
  E.9.10 - Verificacion RO pre-deploy, deploy unico IT-01, revalidacion comercial y restauracion efectiva Render.

.DESCRIPTION
  Modos:
    offline              : validaciones locales (0 red, 0 mutaciones).
    predeploy-ro         : verificacion RO de Render (IT-01 + IT-02), Stripe webhooks DISABLED, PG v2, workers off, health/SHA y sin auth residual.
    deploy-it01-only     : despliega UNICAMENTE IT-01 al SHA autorizado (consumiendo env Stripe existente; IT-02 intacto).
    revalidation-execute : ejecuta revalidacion comercial definitiva E.9.10 + cleanup + confirmacion RO webhooks DISABLED.
    restore-render-it01  : restauracion efectiva de banderas temporales en Render IT-01 + confirmacion RO webhooks DISABLED.
#>
param(
  [ValidateSet('offline', 'predeploy-ro', 'deploy-it01-only', 'revalidation-execute', 'restore-render-it01')]
  [string]$Mode = 'offline'
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
Set-Location 'C:\Users\Beto\Documents\vesper\backend'

$It01 = @{
  Name   = 'drinkquest-api-integration-test-01'
  Id     = 'srv-dccos7brjlhs739od40g'
  Health = 'https://drinkquest-api-integration-test-01.onrender.com/api/v1/health'
}
$It02 = @{
  Name   = 'drinkquest-api-integration-test-02'
  Id     = 'srv-dcg06dks728c73eou7ug'
  Health = 'https://drinkquest-api-integration-test-02.onrender.com/api/v1/health'
}
$PinnedIt02Sha = '5fd345f7a9ca824104ff528b72a5535d0086dea9'
$PinnedPgUser = 'drinkquest_test_v2'
$PinnedPgDb = 'drinkquest_integration_test'
$AuthorizedE9WebhookId = 'we_1UnKJO3bZf7cqrTsyCD5SQdC'
$AuthorizedStripeAccountId = 'acct_1Tpypj3bZf7cqrTs'

$It01ExpectedStripeKeys = @(
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'STRIPE_PRICE_EXPLORER',
  'STRIPE_PRICE_INTERMEDIATE',
  'STRIPE_PRICE_LEGEND',
  'BAR_TRIAL_ENABLED',
  'BAR_TRIAL_DAYS',
  'BAR_GRACE_DAYS',
  'STRIPE_CANCEL_ENABLED'
)
$It02ForbiddenStripeKeys = @(
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'STRIPE_PRICE_EXPLORER',
  'STRIPE_PRICE_INTERMEDIATE',
  'STRIPE_PRICE_LEGEND',
  'BAR_TRIAL_ENABLED',
  'STRIPE_CANCEL_ENABLED'
)
$WorkerDisableKeys = @(
  'DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER',
  'DRINKQUEST_IT_DISABLE_SUBSCRIPTION_CANCELLATION_WORKER'
)
$TempAuthVars = @(
  'DRINKQUEST_IT_E9_10_DEPLOY_IT01_AUTHORIZED',
  'DRINKQUEST_IT_STRIPE_E9_10_REVALIDATE_AUTHORIZED',
  'DRINKQUEST_IT_E9_10_RESTORE_RENDER_AUTHORIZED',
  'DRINKQUEST_IT_E9_DEPLOY_AUTHORIZED',
  'DRINKQUEST_IT_STRIPE_E9_AUTHORIZED',
  'DRINKQUEST_IT_STRIPE_E9_EXECUTE',
  'DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED',
  'DRINKQUEST_IT_STRIPE_E9_CREDENTIALS_CHECK',
  'DRINKQUEST_IT_STRIPE_E9_REQUIRE_WEBHOOK_DISABLED',
  'DRINKQUEST_IT_STRIPE_E9_RESTORE',
  'DRINKQUEST_IT_STRIPE_E9_CLEANUP',
  'DRINKQUEST_IT_STRIPE_E9_PM_DETACH_AUTHORIZED',
  'DRINKQUEST_IT_STRIPE_E9_PM_DETACH_EXECUTE',
  'DRINKQUEST_IT_STRIPE_E9_PM_DETACH_ONLY_ID',
  'DRINKQUEST_IT_STRIPE_E9_MANIFEST_RECONCILE_AUTHORIZED',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET'
)
$InFlightStatuses = @('created', 'build_in_progress', 'update_in_progress', 'pre_deploy_in_progress')

function Write-Safe([string]$Msg) { Write-Host "[e9.10-ops] $Msg" }

function Clear-E910Auth {
  foreach ($n in $TempAuthVars) {
    Remove-Item "Env:$n" -ErrorAction SilentlyContinue
  }
  Write-Safe 'E9_10_TEMPORARY_AUTH_CLEARED=1'
}

function Test-HasProp {
  param([Parameter(Mandatory = $true)]$Obj, [Parameter(Mandatory = $true)][string]$Name)
  if ($null -eq $Obj) { return $false }
  return [bool]($Obj.PSObject.Properties.Name -contains $Name)
}

function Get-OptProp {
  param([Parameter(Mandatory = $true)]$Obj, [Parameter(Mandatory = $true)][string]$Name, $Default = $null)
  if (-not (Test-HasProp -Obj $Obj -Name $Name)) { return $Default }
  return $Obj.$Name
}

function Unwrap-Render {
  param([Parameter(Mandatory = $true)]$Obj, [Parameter(Mandatory = $true)][string]$Key)
  $inner = Get-OptProp -Obj $Obj -Name $Key -Default $null
  if ($null -ne $inner) { return $inner }
  return $Obj
}

function Invoke-RenderJson {
  param([string]$Method, [string]$Uri, [string]$BodyJson = $null)
  $h = @{
    Authorization  = "Bearer $($env:RENDER_API_KEY)"
    Accept         = 'application/json'
    'Content-Type' = 'application/json'
  }
  if ($null -eq $BodyJson) {
    return ((Invoke-WebRequest -Method $Method -Uri $Uri -Headers $h -UseBasicParsing -TimeoutSec 60).Content | ConvertFrom-Json)
  }
  return ((Invoke-WebRequest -Method $Method -Uri $Uri -Headers $h -Body $BodyJson -UseBasicParsing -TimeoutSec 60).Content | ConvertFrom-Json)
}

function Get-RenderEnvMap([string]$ServiceId) {
  $raw = Invoke-RenderJson -Method GET -Uri "https://api.render.com/v1/services/$ServiceId/env-vars?limit=100"
  $map = @{}
  foreach ($row in @($raw)) {
    $ev = Unwrap-Render -Obj $row -Key 'envVar'
    $k = [string](Get-OptProp -Obj $ev -Name 'key' -Default '')
    $v = [string](Get-OptProp -Obj $ev -Name 'value' -Default '')
    if (-not [string]::IsNullOrWhiteSpace($k)) { $map[$k] = $v }
  }
  return $map
}

function Get-LiveCommitSha([string]$ServiceId) {
  $list = Invoke-RenderJson -Method GET -Uri "https://api.render.com/v1/services/$ServiceId/deploys?limit=8"
  foreach ($row in @($list)) {
    $d = Unwrap-Render -Obj $row -Key 'deploy'
    if ([string](Get-OptProp -Obj $d -Name 'status' -Default '') -eq 'live') {
      $c = Get-OptProp -Obj $d -Name 'commit' -Default $null
      if ($null -ne $c) { return [string](Get-OptProp -Obj $c -Name 'id' -Default '') }
    }
  }
  return ''
}

function Assert-ServiceHealth([string]$Url, [string]$Label) {
  $resp = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 90
  if ([int]$resp.StatusCode -ne 200) { throw "${Label}_health_http_$($resp.StatusCode)" }
  $json = $resp.Content | ConvertFrom-Json
  $svc = Get-OptProp -Obj $json -Name 'services' -Default $null
  if ($null -eq $svc) { $svc = $json }
  foreach ($k in @('database', 'redis', 'auth')) {
    $v = [string](Get-OptProp -Obj $svc -Name $k -Default '')
    if ($v -and $v -ne 'ok') { throw "${Label}_service_${k}_not_ok" }
  }
  Write-Safe "HEALTH $Label=200"
}

function Assert-PgV2FromEnvMap($EnvMap, [string]$Label) {
  $pin = if ($EnvMap.ContainsKey('DRINKQUEST_IT_PG_USER_PIN')) { [string]$EnvMap['DRINKQUEST_IT_PG_USER_PIN'] } else { '' }
  $dbUrl = if ($EnvMap.ContainsKey('DATABASE_URL')) { [string]$EnvMap['DATABASE_URL'] } else { '' }
  $hasV2 = ($dbUrl -match "://$PinnedPgUser`:") -or ($dbUrl -match $PinnedPgUser)
  $hasLegacy = ($dbUrl -match '://drinkquest_test:') -or ($pin -eq 'drinkquest_test')
  if ($hasLegacy) { throw "${Label}_pg_legacy_user_detected" }
  if (-not $hasV2 -and $pin -ne $PinnedPgUser) { throw "${Label}_pg_v2_not_confirmed" }
  Write-Safe "PG_V2 $Label=OK pin_present=$([int]($pin -eq $PinnedPgUser))"
}

function Assert-WorkersDisabled($EnvMap, [string]$Label) {
  foreach ($wk in $WorkerDisableKeys) {
    $val = if ($EnvMap.ContainsKey($wk)) { [string]$EnvMap[$wk] } else { '' }
    if ($val -ne '1' -and $val -ne 'true') { throw "${Label}_worker_not_disabled key=$wk" }
  }
  Write-Safe "WORKERS_DISABLED $Label=OK"
}

function Invoke-StripeWebhooksDisabledCheck {
  $key = [string]$env:DQ_IT_STRIPE_SECRET_KEY
  if ([string]::IsNullOrWhiteSpace($key)) { throw 'DQ_IT_STRIPE_SECRET_KEY_missing' }
  if ($key -like 'sk_live_*' -or $key -like 'rk_live_*') { throw 'stripe_live_key_blocked' }
  $env:DRINKQUEST_IT_STRIPE_E9_CREDENTIALS_CHECK = '1'
  $env:DRINKQUEST_IT_STRIPE_E9_REQUIRE_WEBHOOK_DISABLED = '1'
  $env:STRIPE_SECRET_KEY = $key
  if (-not [string]::IsNullOrWhiteSpace([string]$env:DQ_IT_STRIPE_WEBHOOK_SECRET)) {
    $env:STRIPE_WEBHOOK_SECRET = $env:DQ_IT_STRIPE_WEBHOOK_SECRET
  }
  try {
    node .\tools\fase6-3-7e9-stripe-credentials.mjs check
    if ($LASTEXITCODE -ne 0) { throw 'stripe_credentials_or_webhook_disabled_check_failed' }
  } finally {
    Remove-Item Env:STRIPE_SECRET_KEY,Env:STRIPE_WEBHOOK_SECRET,Env:DRINKQUEST_IT_STRIPE_E9_CREDENTIALS_CHECK,Env:DRINKQUEST_IT_STRIPE_E9_REQUIRE_WEBHOOK_DISABLED -ErrorAction SilentlyContinue
  }
  Write-Safe 'STRIPE_WEBHOOKS_DISABLED_VERIFIED=1'
}

function Assert-NoPriorTempAuth {
  $leaked = @()
  foreach ($n in $TempAuthVars) {
    $val = [System.Environment]::GetEnvironmentVariable($n)
    if (-not [string]::IsNullOrWhiteSpace($val)) { $leaked += $n }
  }
  if ($leaked.Count -gt 0) {
    throw ("prior_temp_auth_present count=$($leaked.Count) keys=" + ($leaked -join ','))
  }
  Write-Safe 'PRIOR_TEMP_AUTH_ABSENT=1'
}

# ---------- OFFLINE ----------
if ($Mode -eq 'offline') {
  Write-Safe 'mode=offline'
  Write-Safe "IT01_ID=$($It01.Id) IT02_ID=$($It02.Id)"
  Write-Safe "PINNED_IT02_SHA=$PinnedIt02Sha"
  Write-Safe "PINNED_PG_USER=$PinnedPgUser PINNED_PG_DB=$PinnedPgDb"
  Write-Safe "STRIPE_ACCOUNT=$AuthorizedStripeAccountId WEBHOOK_E9=$AuthorizedE9WebhookId"
  Write-Safe 'DEPLOYS_IT01_MIN=1 DEPLOYS_IT02=0 MIGRATE_REPEAT=0 BACKUP_REPEAT=0'
  Write-Safe 'MUTATIONS=0'
  node .\tools\fase6-3-7e9-10-final-revalidation.mjs offline
  if ($LASTEXITCODE -ne 0) { throw 'e9_10_node_offline_failed' }
  Write-Safe 'OFFLINE_E9_10_OPS=PASS'
  exit 0
}

# ---------- PREDEPLOY-RO ----------
if ($Mode -eq 'predeploy-ro') {
  Write-Safe 'mode=predeploy-ro (READ_ONLY_ZERO_MUTATIONS)'
  Assert-NoPriorTempAuth
  if ([string]::IsNullOrWhiteSpace([string]$env:RENDER_API_KEY)) { throw 'RENDER_API_KEY_missing' }

  $env1 = Get-RenderEnvMap $It01.Id
  $env2 = Get-RenderEnvMap $It02.Id

  Write-Safe '--- IT-01 Stripe & Runtime Env (no secrets printed) ---'
  $missing1 = @()
  foreach ($k in $It01ExpectedStripeKeys) {
    $present = $env1.ContainsKey($k) -and -not [string]::IsNullOrWhiteSpace([string]$env1[$k])
    if (-not $present) { $missing1 += $k }
    if ($k -like '*SECRET*') {
      Write-Safe "IT01_ENV $k present=$([int]$present)"
    } else {
      $v = if ($present) { [string]$env1[$k] } else { 'ABSENT' }
      Write-Safe "IT01_ENV $k=$v"
    }
  }
  if ($missing1.Count -gt 0) { throw ('it01_missing_stripe_env=' + ($missing1 -join ',')) }
  $clockOff = if ($env1.ContainsKey('DRINKQUEST_IT_CLOCK_OFFSET_MS')) { [string]$env1['DRINKQUEST_IT_CLOCK_OFFSET_MS'] } else { 'ABSENT' }
  Write-Safe "IT01_ENV DRINKQUEST_IT_CLOCK_OFFSET_MS=$clockOff"

  Assert-PgV2FromEnvMap $env1 'it01'
  Assert-WorkersDisabled $env1 'it01'

  Write-Safe '--- IT-02 Isolation (must have 0 Stripe vars + pinned SHA) ---'
  foreach ($fk in $It02ForbiddenStripeKeys) {
    if ($env2.ContainsKey($fk) -and -not [string]::IsNullOrWhiteSpace([string]$env2[$fk])) {
      throw "it02_forbidden_stripe_env_present key=$fk"
    }
  }
  Write-Safe 'IT02_STRIPE_VARS_ABSENT=1'
  Assert-PgV2FromEnvMap $env2 'it02'
  Assert-WorkersDisabled $env2 'it02'

  $sha1 = Get-LiveCommitSha $It01.Id
  $sha2 = Get-LiveCommitSha $It02.Id
  Write-Safe "LIVE_SHA it01=$sha1"
  Write-Safe "LIVE_SHA it02=$sha2"
  if ($sha2 -ne $PinnedIt02Sha) { throw "it02_sha_drift got=$sha2 expected=$PinnedIt02Sha" }

  Assert-ServiceHealth $It01.Health 'it01'
  Assert-ServiceHealth $It02.Health 'it02'

  Invoke-StripeWebhooksDisabledCheck
  Write-Safe 'PREDEPLOY_RO=PASS'
  exit 0
}

# ---------- DEPLOY-IT01-ONLY ----------
if ($Mode -eq 'deploy-it01-only') {
  Write-Safe 'mode=deploy-it01-only (IT02_UNTOUCHED=1 MIGRATE_REPEAT=0 BACKUP_REPEAT=0)'
  if ([string]$env:DRINKQUEST_IT_E9_10_DEPLOY_IT01_AUTHORIZED -ne '1') {
    Clear-E910Auth
    throw 'deploy_it01_not_authorized'
  }
  if ([string]::IsNullOrWhiteSpace([string]$env:RENDER_API_KEY)) {
    Clear-E910Auth
    throw 'RENDER_API_KEY_missing'
  }
  $targetSha = [string]$env:DRINKQUEST_IT_E9_TARGET_SHA_IT01
  if ($targetSha -notmatch '^[0-9a-f]{40}$') {
    Clear-E910Auth
    throw 'DRINKQUEST_IT_E9_TARGET_SHA_IT01_must_be_40_hex'
  }
  try {
    # Verificar IT-02 intacto antes
    $sha2Pre = Get-LiveCommitSha $It02.Id
    if ($sha2Pre -ne $PinnedIt02Sha) { throw "it02_sha_mismatch_pre got=$sha2Pre" }

    # Verificar si IT-01 ya esta live en targetSha o en vuelo
    $deploys = Invoke-RenderJson -Method GET -Uri "https://api.render.com/v1/services/$($It01.Id)/deploys?limit=5"
    $deployId = ''
    foreach ($row in @($deploys)) {
      $d = Unwrap-Render -Obj $row -Key 'deploy'
      $st = [string](Get-OptProp -Obj $d -Name 'status' -Default '')
      $c = Get-OptProp -Obj $d -Name 'commit' -Default $null
      $cid = if ($null -ne $c) { [string](Get-OptProp -Obj $c -Name 'id' -Default '') } else { '' }
      if ($st -eq 'live' -and $cid -eq $targetSha) {
        Write-Safe "IT01_ALREADY_LIVE_AT_TARGET_SHA=$targetSha (no redundant deploy)"
        $deployId = [string](Get-OptProp -Obj $d -Name 'id' -Default '')
        break
      }
      if ($InFlightStatuses -contains $st) {
        throw "it01_deploy_already_in_flight status=$st"
      }
    }

    if ([string]::IsNullOrWhiteSpace($deployId)) {
      Write-Safe "TRIGGER_DEPLOY it01 target_sha=$targetSha"
      $body = (@{ commitId = $targetSha; clearCache = 'do_not_clear' } | ConvertTo-Json -Compress)
      $createdRaw = Invoke-RenderJson -Method POST -Uri "https://api.render.com/v1/services/$($It01.Id)/deploys" -BodyJson $body
      $created = Unwrap-Render -Obj $createdRaw -Key 'deploy'
      $deployId = [string](Get-OptProp -Obj $created -Name 'id' -Default '')
      if ([string]::IsNullOrWhiteSpace($deployId)) { throw 'created_deploy_id_missing' }
      Write-Safe "DEPLOY_CREATED id=$deployId"

      $deadline = (Get-Date).AddMinutes(12)
      $finalStatus = ''
      while ((Get-Date) -lt $deadline) {
        Start-Sleep -Seconds 10
        $pollRaw = Invoke-RenderJson -Method GET -Uri "https://api.render.com/v1/services/$($It01.Id)/deploys/$deployId"
        $poll = Unwrap-Render -Obj $pollRaw -Key 'deploy'
        $finalStatus = [string](Get-OptProp -Obj $poll -Name 'status' -Default '')
        Write-Safe "POLL id=$deployId status=$finalStatus"
        if ($finalStatus -eq 'live') { break }
        if ($finalStatus -in @('build_failed', 'update_failed', 'canceled', 'deactivated', 'pre_deploy_failed')) {
          throw "it01_deploy_failed status=$finalStatus"
        }
      }
      if ($finalStatus -ne 'live') { throw "it01_deploy_timeout last_status=$finalStatus" }
    }

    $sha1Post = Get-LiveCommitSha $It01.Id
    $sha2Post = Get-LiveCommitSha $It02.Id
    Write-Safe "POST_LIVE_SHA it01=$sha1Post"
    Write-Safe "POST_LIVE_SHA it02=$sha2Post"
    if ($sha1Post -ne $targetSha) { throw "it01_post_sha_mismatch got=$sha1Post expected=$targetSha" }
    if ($sha2Post -ne $PinnedIt02Sha) { throw "it02_post_sha_drift got=$sha2Post" }

    Assert-ServiceHealth $It01.Health 'it01_post_deploy'
    Assert-ServiceHealth $It02.Health 'it02_post_deploy'
    Write-Safe 'DEPLOY_IT01_ONLY=DONE'
  } finally {
    Clear-E910Auth
  }
  exit 0
}

# ---------- REVALIDATION-EXECUTE ----------
if ($Mode -eq 'revalidation-execute') {
  Write-Safe 'mode=revalidation-execute'
  if (
    [string]$env:DRINKQUEST_IT_STRIPE_E9_10_REVALIDATE_AUTHORIZED -ne '1' -or
    [string]$env:DRINKQUEST_IT_STRIPE_E9_AUTHORIZED -ne '1' -or
    [string]$env:DRINKQUEST_IT_STRIPE_E9_EXECUTE -ne '1' -or
    [string]$env:DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED -ne '1'
  ) {
    Clear-E910Auth
    throw 'revalidation_execute_not_authorized'
  }
  if ([string]::IsNullOrWhiteSpace([string]$env:RENDER_API_KEY)) { Clear-E910Auth; throw 'RENDER_API_KEY_missing' }
  if ([string]::IsNullOrWhiteSpace([string]$env:DQ_IT_STRIPE_SECRET_KEY)) { Clear-E910Auth; throw 'DQ_IT_STRIPE_SECRET_KEY_missing' }
  $targetSha = [string]$env:DRINKQUEST_IT_E9_TARGET_SHA_IT01
  if ($targetSha -notmatch '^[0-9a-f]{40}$') { Clear-E910Auth; throw 'DRINKQUEST_IT_E9_TARGET_SHA_IT01_must_be_40_hex' }

  try {
    Write-Safe 'STEP=1_verify_live_sha_and_webhooks_disabled'
    $sha1 = Get-LiveCommitSha $It01.Id
    $sha2 = Get-LiveCommitSha $It02.Id
    if ($sha1 -ne $targetSha) { throw "it01_not_at_target_sha got=$sha1 expected=$targetSha" }
    if ($sha2 -ne $PinnedIt02Sha) { throw "it02_sha_drift got=$sha2" }
    Assert-ServiceHealth $It01.Health 'it01_pre_run'
    Assert-ServiceHealth $It02.Health 'it02_pre_run'
    Invoke-StripeWebhooksDisabledCheck

    Write-Safe 'STEP=2_manual_webhook_enable_pause'
    Write-Safe "MANUAL: habilitar SOLO webhook E9 $AuthorizedE9WebhookId en Stripe Dashboard"
    Write-Safe 'MANUAL: webhook Sandbox->produccion debe seguir DISABLED'
    Write-Host 'Presione Enter tras habilitar SOLO el webhook E9...'
    [void][System.Console]::ReadLine()

    Write-Safe 'STEP=3_execute_final_runner'
    if ([string]::IsNullOrWhiteSpace([string]$env:DRINKQUEST_IT_STRIPE_E9_CLEANUP)) {
      $env:DRINKQUEST_IT_STRIPE_E9_CLEANUP = '1'
    }
    node .\tools\fase6-3-7e9-10-final-revalidation.mjs execute-final
    if ($LASTEXITCODE -ne 0) { throw 'e9_10_execute_final_failed' }

    Write-Safe 'STEP=4_manual_webhook_disable_and_ro_confirm'
    Write-Safe "MANUAL: deshabilitar webhook E9 $AuthorizedE9WebhookId en Stripe Dashboard"
    Write-Host 'Presione Enter tras deshabilitar el webhook E9...'
    [void][System.Console]::ReadLine()
    Invoke-StripeWebhooksDisabledCheck

    Write-Safe 'STEP=5_final_health'
    Assert-ServiceHealth $It01.Health 'it01_post_run'
    Assert-ServiceHealth $It02.Health 'it02_post_run'
    Write-Safe 'E9_10_REVALIDATION_EXECUTE=DONE'
    Write-Safe 'NEXT=revisar e9-10-results.json + ejecutar casos DrinkQuest E2E pendientes + restore-render-it01 al cerrar E.9'
  } finally {
    Clear-E910Auth
  }
  exit 0
}

# ---------- RESTORE-RENDER-IT01 ----------
if ($Mode -eq 'restore-render-it01') {
  Write-Safe 'mode=restore-render-it01 (efectiva en Render IT-01; IT-02 intacto)'
  if ([string]$env:DRINKQUEST_IT_E9_10_RESTORE_RENDER_AUTHORIZED -ne '1') {
    Clear-E910Auth
    throw 'restore_render_it01_not_authorized'
  }
  if ([string]::IsNullOrWhiteSpace([string]$env:RENDER_API_KEY)) { Clear-E910Auth; throw 'RENDER_API_KEY_missing' }
  try {
    # 1) Confirmar ambos webhooks DISABLED antes de restaurar
    Invoke-StripeWebhooksDisabledCheck

    # 2) Leer env actual de IT-01 y restaurar banderas temporales (conservando PG v2 y workers off)
    $env1 = Get-RenderEnvMap $It01.Id
    Assert-PgV2FromEnvMap $env1 'it01_pre_restore'
    Assert-WorkersDisabled $env1 'it01_pre_restore'

    $restorePlain = [ordered]@{
      BAR_TRIAL_ENABLED     = 'false'
      STRIPE_CANCEL_ENABLED = 'false'
    }
    foreach ($k in $restorePlain.Keys) {
      $body = (@{ value = $restorePlain[$k] } | ConvertTo-Json -Compress)
      [void](Invoke-RenderJson -Method PUT -Uri "https://api.render.com/v1/services/$($It01.Id)/env-vars/$k" -BodyJson $body)
      Write-Safe "RESTORED_ENV it01 $k=$($restorePlain[$k])"
    }
    if ($env1.ContainsKey('DRINKQUEST_IT_CLOCK_OFFSET_MS')) {
      [void](Invoke-RenderJson -Method DELETE -Uri "https://api.render.com/v1/services/$($It01.Id)/env-vars/DRINKQUEST_IT_CLOCK_OFFSET_MS")
      Write-Safe 'DELETED_ENV it01 DRINKQUEST_IT_CLOCK_OFFSET_MS'
    }

    # 3) Confirmar lectura RO post-restore
    $env1Post = Get-RenderEnvMap $It01.Id
    if ($env1Post['BAR_TRIAL_ENABLED'] -ne 'false' -or $env1Post['STRIPE_CANCEL_ENABLED'] -ne 'false') {
      throw 'restore_render_verify_failed'
    }
    Assert-PgV2FromEnvMap $env1Post 'it01_post_restore'
    Assert-WorkersDisabled $env1Post 'it01_post_restore'

    $sha2 = Get-LiveCommitSha $It02.Id
    if ($sha2 -ne $PinnedIt02Sha) { throw "it02_sha_drift got=$sha2" }
    Write-Safe 'RESTORE_RENDER_IT01=DONE (trigger deploy IT-01 si requiere aplicar env en proceso vivo)'
  } finally {
    Clear-E910Auth
  }
  exit 0
}
