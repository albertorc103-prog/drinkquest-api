#Requires -Version 5.1
<#
.SYNOPSIS
  E.9.7 / E.9.7.1 — Despliegue agrupado IT-01 + IT-02 (StrictMode-safe Render unwrap).

.DESCRIPTION
  -Prepare: plan + guards offline.
  -Execute: env IT-01 + deploy IT-01 + deploy_only IT-02 (autorizado).
  -Resume: reanuda tras fallo de parseo; no reescribe env; no auto-retry si outcome desconocido.
#>
param(
  [switch]$Prepare,
  [switch]$Execute,
  [switch]$Resume,
  [switch]$SkipWebhookPause,
  [switch]$SkipHealthWait
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
Set-Location 'C:\Users\Beto\Documents\vesper\backend'

$AuthorizedShaIt01 = 'e294a4d6d3d36ea701177827579c6195ca43e3fa'
$AuthorizedShaIt02 = '5fd345f7a9ca824104ff528b72a5535d0086dea9'
$It01 = @{ Name = 'drinkquest-api-integration-test-01'; Id = 'srv-dccos7brjlhs739od40g'; Health = 'https://drinkquest-api-integration-test-01.onrender.com/api/v1/health' }
$It02 = @{ Name = 'drinkquest-api-integration-test-02'; Id = 'srv-dcg06dks728c73eou7ug'; Health = 'https://drinkquest-api-integration-test-02.onrender.com/api/v1/health' }
$ItServiceIds = @($It01.Id, $It02.Id)
$PinnedPgUser = 'drinkquest_test_v2'
$PinnedPgDb = 'drinkquest_integration_test'
$AuthorizedE9WebhookEndpointId = 'we_1UnKJO3bZf7cqrTsyCD5SQdC'
$AuthorizedStripeAccountId = 'acct_1Tpypj3bZf7cqrTs'

$It01PlainEnv = [ordered]@{
  DRINKQUEST_IT_PG_USER_PIN                              = 'drinkquest_test_v2'
  STRIPE_PRICE_EXPLORER                                  = 'price_1TpzXk3bZf7cqrTscPlvWVTe'
  STRIPE_PRICE_INTERMEDIATE                              = 'price_1TpzaG3bZf7cqrTs0KmSStHJ'
  STRIPE_PRICE_LEGEND                                    = 'price_1Tpzbi3bZf7cqrTswAMvRjjW'
  BAR_TRIAL_ENABLED                                      = 'true'
  BAR_TRIAL_DAYS                                         = '30'
  BAR_GRACE_DAYS                                         = '7'
  STRIPE_CANCEL_ENABLED                                  = 'true'
  DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER          = '1'
  DRINKQUEST_IT_DISABLE_SUBSCRIPTION_CANCELLATION_WORKER = '1'
}

$It01SecretKeys = @('STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET')

$It02Forbidden = @(
  'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET',
  'STRIPE_PRICE_EXPLORER', 'STRIPE_PRICE_INTERMEDIATE', 'STRIPE_PRICE_LEGEND',
  'BAR_TRIAL_ENABLED', 'STRIPE_CANCEL_ENABLED'
)

$InFlightStatuses = @(
  'created', 'build_in_progress', 'update_in_progress', 'pre_deploy_in_progress'
)

function Write-Safe([string]$Message) { Write-Host "[e9.7-deploy] $Message" }

function Clear-DeployAuth {
  foreach ($n in @(
    'DRINKQUEST_IT_E9_DEPLOY_AUTHORIZED',
    'DRINKQUEST_IT_STRIPE_E9_AUTHORIZED',
    'DRINKQUEST_IT_STRIPE_E9_EXECUTE',
    'DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED'
  )) {
    Remove-Item "Env:$n" -ErrorAction SilentlyContinue
  }
}

# --- StrictMode-safe property access (E.9.7.1) ---
function Test-HasProp {
  param([Parameter(Mandatory = $true)]$Object, [Parameter(Mandatory = $true)][string]$Name)
  if ($null -eq $Object) { return $false }
  return [bool]($Object.PSObject.Properties.Name -contains $Name)
}

function Get-OptionalProp {
  param(
    [Parameter(Mandatory = $true)]$Object,
    [Parameter(Mandatory = $true)][string]$Name,
    $Default = $null
  )
  if (-not (Test-HasProp -Object $Object -Name $Name)) { return $Default }
  return $Object.$Name
}

function Get-RenderNested {
  param(
    [Parameter(Mandatory = $true)]$Object,
    [Parameter(Mandatory = $true)][string]$WrapperKey
  )
  if ($null -eq $Object) { throw "render_entity_null wrapper=$WrapperKey" }
  $inner = Get-OptionalProp -Object $Object -Name $WrapperKey -Default $null
  if ($null -ne $inner) { return $inner }
  return $Object
}

function Get-RenderDeploy {
  param([Parameter(Mandatory = $true)]$Object)
  return (Get-RenderNested -Object $Object -WrapperKey 'deploy')
}

function Get-RenderEnvVar {
  param([Parameter(Mandatory = $true)]$Object)
  return (Get-RenderNested -Object $Object -WrapperKey 'envVar')
}

function Get-DeployId {
  param([Parameter(Mandatory = $true)]$Deploy)
  $id = [string](Get-OptionalProp -Object $Deploy -Name 'id' -Default '')
  if ([string]::IsNullOrWhiteSpace($id)) { throw 'deploy_id_missing' }
  return $id
}

function Get-DeployCommitId {
  param([Parameter(Mandatory = $true)]$Deploy)
  $commit = Get-OptionalProp -Object $Deploy -Name 'commit' -Default $null
  if ($null -eq $commit) { throw 'deploy_commit_missing' }
  $id = [string](Get-OptionalProp -Object $commit -Name 'id' -Default '')
  if ([string]::IsNullOrWhiteSpace($id)) { throw 'deploy_commit_id_missing' }
  return $id
}

function Get-DeployStatus {
  param([Parameter(Mandatory = $true)]$Deploy)
  return [string](Get-OptionalProp -Object $Deploy -Name 'status' -Default '')
}

function Get-PgUserFromDatabaseUrl([string]$Url) {
  if ([string]::IsNullOrWhiteSpace($Url)) { throw 'database_url_empty' }
  $norm = $Url -replace '^postgresql:', 'http:' -replace '^postgres:', 'http:'
  $u = [Uri]$norm
  $userInfo = $u.UserInfo
  if ([string]::IsNullOrWhiteSpace($userInfo)) { throw 'database_url_user_missing' }
  $user = [Uri]::UnescapeDataString(($userInfo -split ':', 2)[0])
  $db = [Uri]::UnescapeDataString(($u.AbsolutePath.TrimStart('/') -split '/')[0])
  return @{ User = $user; Database = $db; Host = $u.Host.ToLowerInvariant() }
}

function Assert-DatabaseUrlV2([string]$Url, [string]$Label) {
  $p = Get-PgUserFromDatabaseUrl $Url
  if ($p.User -eq 'drinkquest_test') { throw "$Label database_url_uses_compromised_user" }
  if ($p.User -ne $PinnedPgUser) { throw "$Label database_url_user_mismatch" }
  if ($p.Database -ne $PinnedPgDb) { throw "$Label database_url_db_mismatch" }
  Write-Safe "DATABASE_URL_USER_OK label=$Label user=$PinnedPgUser db=$PinnedPgDb host_suffix=$($p.Host.Substring([Math]::Max(0,$p.Host.Length-24)))"
}

$modeCount = @($Prepare, $Execute, $Resume) | Where-Object { $_ } | Measure-Object | Select-Object -ExpandProperty Count
if ($modeCount -ne 1) {
  throw 'Indique exactamente uno de -Prepare, -Execute o -Resume'
}

# ---------- PREPARE ----------
if ($Prepare) {
  Write-Safe 'mode=deploy-prepare'
  Write-Safe "AUTHORIZED_SHA_IT01=$AuthorizedShaIt01"
  Write-Safe "AUTHORIZED_SHA_IT02=$AuthorizedShaIt02"
  Write-Safe "IT01_ID=$($It01.Id) name=$($It01.Name)"
  Write-Safe "IT02_ID=$($It02.Id) name=$($It02.Name)"
  Write-Safe "PINNED_PG_USER=$PinnedPgUser"
  Write-Safe "ACCOUNT_PIN=$AuthorizedStripeAccountId"
  Write-Safe "WEBHOOK_E9_PIN=$AuthorizedE9WebhookEndpointId"
  Write-Safe 'WEBHOOK_E9_MUST_STAY_DISABLED_UNTIL_PAUSE=1'
  Write-Safe 'PROD_UNTOUCHED=1'
  Write-Safe 'MIGRATE_REPEAT=0 BACKUP_REPEAT=0'
  Write-Safe 'EXTERNAL_PG=blocked stripe_runner_needs_no_pg=1'
  Write-Safe 'DEPLOYS_MIN=2 (IT01 commit + IT02 deploy_only)'
  Write-Safe 'STRICTMODE_SAFE_UNWRAP=1'
  Write-Safe 'RESUME_AVAILABLE=1'
  Write-Safe ("IT01_PLAIN_ENV_KEYS=" + (($It01PlainEnv.Keys | ForEach-Object { $_ }) -join ','))
  Write-Safe 'IT01_SECRET_FROM=DQ_IT_STRIPE_SECRET_KEY,DQ_IT_STRIPE_WEBHOOK_SECRET'
  Write-Safe 'IT02_STRIPE_ENV=forbidden'
  Write-Safe "SECRET_PRESENT DQ_IT_STRIPE_SECRET_KEY=$(-not [string]::IsNullOrWhiteSpace($env:DQ_IT_STRIPE_SECRET_KEY))"
  Write-Safe "SECRET_PRESENT DQ_IT_STRIPE_WEBHOOK_SECRET=$(-not [string]::IsNullOrWhiteSpace($env:DQ_IT_STRIPE_WEBHOOK_SECRET))"
  Write-Safe "SECRET_PRESENT RENDER_API_KEY=$(-not [string]::IsNullOrWhiteSpace($env:RENDER_API_KEY))"
  node .\tools\fase6-3-7e9-7-grouped-deploy-offline.mjs
  if ($LASTEXITCODE -ne 0) { throw 'offline_grouped_deploy_failed' }
  node .\tools\fase6-3-7e9-7-render-response.mjs
  if ($LASTEXITCODE -ne 0) { throw 'offline_render_response_failed' }
  node .\tools\fase6-3-7e9-6-revalidate-backup.mjs
  if ($LASTEXITCODE -ne 0) { throw 'backup_revalidate_failed' }
  node .\tools\fase6-3-7e9-6-pg-user-rotation-offline.mjs
  if ($LASTEXITCODE -ne 0) { throw 'pg_rotation_offline_failed' }
  Write-Safe 'GO_PREPARE=PASS'
  Write-Safe 'NEXT=-Execute o -Resume con DRINKQUEST_IT_E9_DEPLOY_AUTHORIZED=1'
  exit 0
}

# ---------- shared Render helpers (Execute / Resume) ----------
Write-Safe ("mode=" + $(if ($Resume) { 'deploy-resume' } else { 'deploy-execute' }))
if ([string]$env:DRINKQUEST_IT_E9_DEPLOY_AUTHORIZED -ne '1') {
  Clear-DeployAuth
  throw 'deploy_execute_not_authorized'
}
if ([string]::IsNullOrWhiteSpace($env:RENDER_API_KEY)) { throw 'RENDER_API_KEY ausente' }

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

function Get-ServiceEnvMap([string]$ServiceId) {
  if ($ItServiceIds -notcontains $ServiceId) { throw 'service_id_rejected' }
  $mapOut = @{}
  $page = Get-Json GET "https://api.render.com/v1/services/$ServiceId/env-vars?limit=100" $null
  foreach ($row in @($page)) {
    $ev = Get-RenderEnvVar -Object $row
    $k = [string](Get-OptionalProp -Object $ev -Name 'key' -Default '')
    if (-not [string]::IsNullOrWhiteSpace($k)) {
      $mapOut[$k] = [string](Get-OptionalProp -Object $ev -Name 'value' -Default '')
    }
  }
  return $mapOut
}

function Set-ServiceEnv([string]$ServiceId, [string]$Key, [string]$Value) {
  if ($ItServiceIds -notcontains $ServiceId) { throw 'service_id_rejected' }
  if ($ServiceId -eq $It02.Id -and $It02Forbidden -contains $Key) {
    throw "it02_stripe_env_forbidden key=$Key"
  }
  $body = @{ value = $Value } | ConvertTo-Json -Compress
  Invoke-WebRequest -Method PUT -Uri "https://api.render.com/v1/services/$ServiceId/env-vars/$([uri]::EscapeDataString($Key))" -Headers $headers -Body $body -UseBasicParsing | Out-Null
  Write-Safe "ENV_SET service=$ServiceId key=$Key value_printed=0"
}

function Get-RecentDeploys([string]$ServiceId, [int]$Limit = 12) {
  $list = Get-Json GET "https://api.render.com/v1/services/$ServiceId/deploys?limit=$Limit" $null
  $out = @()
  foreach ($row in @($list)) {
    $out += ,(Get-RenderDeploy -Object $row)
  }
  return $out
}

function Get-LiveCommit([string]$ServiceId) {
  foreach ($d in (Get-RecentDeploys $ServiceId 8)) {
    if ((Get-DeployStatus $d) -eq 'live') {
      try { return (Get-DeployCommitId $d) } catch { continue }
    }
  }
  return ''
}

function Wait-DeployLive([string]$ServiceId, [string]$DeployId) {
  $deadline = (Get-Date).AddMinutes(20)
  $polls = 0
  do {
    $polls += 1
    if ($polls -gt 80) { throw 'deploy_poll_limit' }
    $cur = Get-Json GET "https://api.render.com/v1/services/$ServiceId/deploys/$DeployId" $null
    $item = Get-RenderDeploy -Object $cur
    $st = Get-DeployStatus $item
    $cid = ''
    try { $cid = Get-DeployCommitId $item } catch { $cid = 'unknown' }
    Write-Safe "DEPLOY_POLL id=$ServiceId deploy=$DeployId status=$st commit=$cid"
    if ($st -in @('live', 'build_failed', 'update_failed', 'canceled', 'deactivated', 'pre_deploy_failed')) {
      return $item
    }
    Start-Sleep -Seconds 15
  } while ((Get-Date) -lt $deadline)
  throw 'deploy_timeout'
}

function Assert-ServiceIdentity($Target, [string]$ExpectedBranch) {
  $svc = Get-Json GET "https://api.render.com/v1/services/$($Target.Id)" $null
  if ([string](Get-OptionalProp -Object $svc -Name 'name' -Default '') -ne $Target.Name) {
    throw "name_mismatch $($Target.Id)"
  }
  if ([string](Get-OptionalProp -Object $svc -Name 'branch' -Default '') -ne $ExpectedBranch) {
    throw "branch_mismatch $($Target.Name)"
  }
  if ([string](Get-OptionalProp -Object $svc -Name 'name' -Default '') -eq 'drinkquest-api') {
    throw 'prod_service_rejected'
  }
  $details = Get-OptionalProp -Object $svc -Name 'serviceDetails' -Default $null
  $plan = if ($null -ne $details) { [string](Get-OptionalProp -Object $details -Name 'plan' -Default '') } else { '' }
  Write-Safe "IDENTITY_OK name=$($Target.Name) branch=$ExpectedBranch plan=$plan"
  return $svc
}

function Assert-HealthDeps([string]$Url, [string]$Label) {
  $h = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 90
  if ([int]$h.StatusCode -ne 200) { throw "${Label}_health_not_200" }
  $json = $h.Content | ConvertFrom-Json
  $svc = Get-OptionalProp -Object $json -Name 'services' -Default $null
  if ($null -eq $svc) { $svc = $json }
  $db = [string](Get-OptionalProp -Object $svc -Name 'database' -Default '')
  $redis = [string](Get-OptionalProp -Object $svc -Name 'redis' -Default '')
  $auth = [string](Get-OptionalProp -Object $svc -Name 'auth' -Default '')
  $storage = [string](Get-OptionalProp -Object $svc -Name 'storage' -Default '')
  if ($db -and $db -ne 'ok') { throw "${Label}_database_not_ok" }
  if ($redis -and $redis -ne 'ok') { throw "${Label}_redis_not_ok" }
  if ($auth -and $auth -ne 'ok') { throw "${Label}_auth_not_ok" }
  Write-Safe "HEALTH $Label status=200 database=$db redis=$redis auth=$auth storage=$storage"
  return $json
}

function Assert-WorkerFlagsDisabled($EnvMap, [string]$Label) {
  foreach ($wk in @(
    'DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER',
    'DRINKQUEST_IT_DISABLE_SUBSCRIPTION_CANCELLATION_WORKER'
  )) {
    if (-not $EnvMap.ContainsKey($wk)) { throw "${Label}_worker_flag_missing_$wk" }
    $v = [string]$EnvMap[$wk]
    if ($v -notin @('1', 'true', 'TRUE', 'yes', 'on')) { throw "${Label}_worker_not_disabled_$wk" }
  }
  Write-Safe "WORKERS_DISABLED_OK label=$Label"
}

function Assert-It01EnvConfigured($EnvMap, [switch]$ExpectSecretsPresent) {
  $checked = 0
  foreach ($k in $It01PlainEnv.Keys) {
    if (-not $EnvMap.ContainsKey($k)) { throw "it01_env_missing_$k" }
    if ([string]$EnvMap[$k] -ne [string]$It01PlainEnv[$k]) {
      throw "it01_env_mismatch_$k"
    }
    $checked += 1
  }
  foreach ($sk in $It01SecretKeys) {
    if (-not $EnvMap.ContainsKey($sk)) { throw "it01_secret_missing_$sk" }
    $val = [string]$EnvMap[$sk]
    if ($ExpectSecretsPresent -and [string]::IsNullOrWhiteSpace($val)) {
      throw "it01_secret_empty_$sk"
    }
    if ($sk -eq 'STRIPE_SECRET_KEY') {
      if ($val -like 'sk_live_*' -or $val -like 'rk_live_*') { throw 'it01_stripe_live_key_blocked' }
      if (-not ($val -like 'rk_test_*' -or $val -like 'sk_test_*')) { throw 'it01_stripe_key_shape' }
    }
    if ($sk -eq 'STRIPE_WEBHOOK_SECRET' -and -not $val.StartsWith('whsec_')) {
      throw 'it01_webhook_secret_shape'
    }
    $checked += 1
    Write-Safe "IT01_SECRET_OK key=$sk present=1 value_printed=0"
  }
  if ($checked -ne 12) { throw "it01_env_count_expected_12 got=$checked" }
  Write-Safe 'IT01_ENV_12_VERIFIED=1 rewrite=0'
}

function Search-RenderLogs([string]$ServiceId, [string]$OwnerId, [string]$Text) {
  $startIso = (Get-Date).ToUniversalTime().AddHours(-2).ToString('o')
  $endIso = (Get-Date).ToUniversalTime().AddMinutes(2).ToString('o')
  $uri = "https://api.render.com/v1/logs?ownerId=$([uri]::EscapeDataString($OwnerId))&resource=$([uri]::EscapeDataString($ServiceId))&limit=20&direction=backward&startTime=$([uri]::EscapeDataString($startIso))&endTime=$([uri]::EscapeDataString($endIso))&text=$([uri]::EscapeDataString($Text))"
  try {
    $obj = Get-Json GET $uri $null
    $logs = Get-OptionalProp -Object $obj -Name 'logs' -Default @()
    $count = @($logs).Count
    Write-Safe "LOGCOUNT service=$ServiceId text=$Text count=$count"
    return $count
  } catch {
    Write-Safe "LOGERR service=$ServiceId text=$Text msg=$($_.Exception.Message)"
    return -1
  }
}

function Get-It01ResumePlan {
  param([object[]]$Deploys, [string]$AuthorizedSha)
  $liveMatch = $null
  $inProgressMatch = $null
  $unknownOutcome = $false
  foreach ($d in @($Deploys)) {
    $st = Get-DeployStatus $d
    $cid = ''
    try { $cid = Get-DeployCommitId $d } catch { continue }
    if ($cid -ne $AuthorizedSha) { continue }
    if ($st -eq 'live') { $liveMatch = $d; break }
    if ($InFlightStatuses -contains $st) { $inProgressMatch = $d; break }
    if ([string]::IsNullOrWhiteSpace($st)) { $unknownOutcome = $true }
  }
  if ($null -ne $liveMatch) {
    return @{ Action = 'verify_live'; DeployId = (Get-DeployId $liveMatch); Detail = 'authorized_sha_already_live' }
  }
  if ($null -ne $inProgressMatch) {
    return @{ Action = 'wait'; DeployId = (Get-DeployId $inProgressMatch); Detail = "in_progress status=$(Get-DeployStatus $inProgressMatch)" }
  }
  if ($unknownOutcome) {
    return @{ Action = 'blocked_ambiguous'; DeployId = ''; Detail = 'DEPLOY_OUTCOME_UNKNOWN_do_not_auto_retry' }
  }
  return @{ Action = 'request_one'; DeployId = ''; Detail = 'no_valid_pending_or_live_authorized_deploy' }
}

function Get-It02AdoptionPlan {
  param([object[]]$Deploys, [string]$AuthorizedSha, [datetime]$Now = $(Get-Date).ToUniversalTime())
  $maxAge = [TimeSpan]::FromHours(12)
  $liveOk = $false
  $recentLive = $false
  foreach ($d in @($Deploys)) {
    $cid = ''
    try { $cid = Get-DeployCommitId $d } catch { continue }
    if ($cid -ne $AuthorizedSha) { continue }
    $st = Get-DeployStatus $d
    if ($InFlightStatuses -contains $st) {
      return @{ Action = 'wait'; DeployId = (Get-DeployId $d); Detail = 'it02_deploy_in_progress' }
    }
    if ($st -eq 'live') {
      $liveOk = $true
      $finishedRaw = Get-OptionalProp -Object $d -Name 'finishedAt' -Default $null
      if ($null -eq $finishedRaw) { $finishedRaw = Get-OptionalProp -Object $d -Name 'updatedAt' -Default $null }
      if ($null -eq $finishedRaw) { $finishedRaw = Get-OptionalProp -Object $d -Name 'createdAt' -Default $null }
      if ($null -ne $finishedRaw) {
        try {
          $ft = [datetime]::Parse([string]$finishedRaw).ToUniversalTime()
          if (($Now - $ft) -le $maxAge) { $recentLive = $true }
        } catch { }
      }
    }
  }
  if (-not $liveOk) {
    return @{ Action = 'blocked'; DeployId = ''; Detail = 'it02_live_sha_mismatch_or_missing' }
  }
  if ($recentLive) {
    return @{ Action = 'skip_verify'; DeployId = ''; Detail = 'recent_live_same_sha_assume_env_adopted' }
  }
  return @{ Action = 'deploy_only'; DeployId = ''; Detail = 'no_recent_live_redeploy_for_env_adoption' }
}

function Invoke-StripePrecheckDisabledWebhook {
  if ([string]::IsNullOrWhiteSpace($env:DQ_IT_STRIPE_SECRET_KEY)) {
    Write-Safe 'STRIPE_PRECHECK=SKIPPED (DQ_IT_STRIPE_SECRET_KEY ausente en resume)'
    return
  }
  $skLocal = [string]$env:DQ_IT_STRIPE_SECRET_KEY
  if ($skLocal -like 'sk_live_*' -or $skLocal -like 'rk_live_*') { throw 'stripe_live_key_blocked' }
  $whLocal = [string]$env:DQ_IT_STRIPE_WEBHOOK_SECRET
  $prevCred = $env:DRINKQUEST_IT_STRIPE_E9_CREDENTIALS_CHECK
  $prevReq = $env:DRINKQUEST_IT_STRIPE_E9_REQUIRE_WEBHOOK_DISABLED
  try {
    $env:DRINKQUEST_IT_STRIPE_E9_CREDENTIALS_CHECK = '1'
    $env:DRINKQUEST_IT_STRIPE_E9_REQUIRE_WEBHOOK_DISABLED = '1'
    $env:STRIPE_SECRET_KEY = $skLocal
    if (-not [string]::IsNullOrWhiteSpace($whLocal)) { $env:STRIPE_WEBHOOK_SECRET = $whLocal }
    node .\tools\fase6-3-7e9-stripe-credentials.mjs check
    if ($LASTEXITCODE -ne 0) { throw 'stripe_precheck_credentials_failed' }
  } finally {
    Remove-Item Env:STRIPE_SECRET_KEY -ErrorAction SilentlyContinue
    Remove-Item Env:STRIPE_WEBHOOK_SECRET -ErrorAction SilentlyContinue
    if ($null -eq $prevCred -or $prevCred -eq '') {
      Remove-Item Env:DRINKQUEST_IT_STRIPE_E9_CREDENTIALS_CHECK -ErrorAction SilentlyContinue
    } else { $env:DRINKQUEST_IT_STRIPE_E9_CREDENTIALS_CHECK = $prevCred }
    if ($null -eq $prevReq -or $prevReq -eq '') {
      Remove-Item Env:DRINKQUEST_IT_STRIPE_E9_REQUIRE_WEBHOOK_DISABLED -ErrorAction SilentlyContinue
    } else { $env:DRINKQUEST_IT_STRIPE_E9_REQUIRE_WEBHOOK_DISABLED = $prevReq }
  }
}

function Invoke-PostVerify($Svc1, $Svc2) {
  Write-Safe 'STAGE=post_verify'
  $env1b = Get-ServiceEnvMap $It01.Id
  $env2b = Get-ServiceEnvMap $It02.Id
  Assert-DatabaseUrlV2 ([string]$env1b['DATABASE_URL']) 'it01_post'
  Assert-DatabaseUrlV2 ([string]$env2b['DATABASE_URL']) 'it02_post'
  Assert-It01EnvConfigured $env1b -ExpectSecretsPresent
  Assert-WorkerFlagsDisabled $env1b 'it01_post'
  Assert-WorkerFlagsDisabled $env2b 'it02_post'
  foreach ($fk in $It02Forbidden) {
    if ($env2b.ContainsKey($fk)) {
      Write-Safe "IT02_KEY_WARN $fk present=1 (no escrito por E.9.7; revisar manual)"
    } else {
      Write-Safe "IT02_KEY_CHECK $fk present=0"
    }
  }
  $owner1 = [string](Get-OptionalProp -Object $Svc1 -Name 'ownerId' -Default '')
  $owner2 = [string](Get-OptionalProp -Object $Svc2 -Name 'ownerId' -Default '')
  if ($owner1) {
    $null = Search-RenderLogs $It01.Id $owner1 'pg_ok'
    $null = Search-RenderLogs $It01.Id $owner1 'drinkquest_test_v2'
    $null = Search-RenderLogs $It01.Id $owner1 'storage_deletion_worker_disabled'
  }
  if ($owner2) {
    $null = Search-RenderLogs $It02.Id $owner2 'api_start'
  }
  Write-Safe 'PG_ADOPTION_EVIDENCE=health_database_ok+env_user_v2+it01_pg_user_pin'
  Write-Safe "LIVE_SHA it01=$(Get-LiveCommit $It01.Id)"
  Write-Safe "LIVE_SHA it02=$(Get-LiveCommit $It02.Id)"
  Write-Safe 'HARNESS_PROBES=not_authorized_this_command'
  Write-Safe 'PG_LEGACY_SESSION_CHECK=BLOCKED_no_external_pg (revoke drinkquest_test → NO_GO)'
  Write-Safe 'WEBHOOK_E9_STILL_DISABLED_UNTIL_MANUAL=1'
  Write-Safe 'STAGE=post_verify GO=PASS'
}

function Invoke-WebhookPauseIfNeeded {
  if (-not $SkipWebhookPause) {
    Write-Safe 'STAGE=webhook_pause'
    Write-Safe 'MANUAL: habilitar webhook E9 SOLO tras health+SHA+PG_v2 OK'
    Write-Safe 'MANUAL: confirmar webhook Sandbox→prod DISABLED'
    Write-Host 'Presione Enter tras habilitar el webhook E9 (o Ctrl+C para abortar)...'
    [void][System.Console]::ReadLine()
    Write-Safe 'STAGE=webhook_pause DONE'
  } else {
    Write-Safe 'STAGE=webhook_pause SKIPPED'
  }
}

try {
  Write-Safe 'STAGE=precheck GO?'
  $svc1 = Assert-ServiceIdentity $It01 'integration/cloud-it'
  $svc2 = Assert-ServiceIdentity $It02 'integration/cloud-it'

  $env1 = Get-ServiceEnvMap $It01.Id
  $env2 = Get-ServiceEnvMap $It02.Id
  if (-not $env1.ContainsKey('DATABASE_URL')) { throw 'it01_database_url_missing' }
  if (-not $env2.ContainsKey('DATABASE_URL')) { throw 'it02_database_url_missing' }
  Assert-DatabaseUrlV2 ([string]$env1['DATABASE_URL']) 'it01'
  Assert-DatabaseUrlV2 ([string]$env2['DATABASE_URL']) 'it02'

  if ($Execute) {
    if ([string]::IsNullOrWhiteSpace($env:DQ_IT_STRIPE_SECRET_KEY)) { throw 'DQ_IT_STRIPE_SECRET_KEY ausente' }
    if ([string]::IsNullOrWhiteSpace($env:DQ_IT_STRIPE_WEBHOOK_SECRET)) { throw 'DQ_IT_STRIPE_WEBHOOK_SECRET ausente' }
    $sk = [string]$env:DQ_IT_STRIPE_SECRET_KEY
    if ($sk -like 'sk_live_*' -or $sk -like 'rk_live_*') { throw 'stripe_live_key_blocked' }
    if (-not ($sk -like 'rk_test_*' -or $sk -like 'sk_test_*')) { throw 'stripe_key_format_unauthorized' }
    $wh = [string]$env:DQ_IT_STRIPE_WEBHOOK_SECRET
    if (-not $wh.StartsWith('whsec_')) { throw 'webhook_secret_shape' }
    Assert-WorkerFlagsDisabled $env2 'it02_pre'
    Invoke-StripePrecheckDisabledWebhook
    Write-Safe 'STAGE=precheck GO=PASS'

    Write-Safe 'STAGE=it01_env_apply'
    foreach ($k in $It01PlainEnv.Keys) {
      Set-ServiceEnv $It01.Id $k ([string]$It01PlainEnv[$k])
    }
    Set-ServiceEnv $It01.Id 'STRIPE_SECRET_KEY' $sk
    Set-ServiceEnv $It01.Id 'STRIPE_WEBHOOK_SECRET' $wh
    Write-Safe 'IT02_STRIPE_SKIP=1'
    Write-Safe 'STAGE=it01_env_apply GO=PASS'

    Write-Safe 'STAGE=it01_deploy'
    $payload1 = @{ commitId = $AuthorizedShaIt01; clearCache = 'do_not_clear' } | ConvertTo-Json
    $created1 = Get-Json POST "https://api.render.com/v1/services/$($It01.Id)/deploys" $payload1
    $dep1 = Get-RenderDeploy -Object $created1
    $dep1Id = Get-DeployId $dep1
    Write-Safe "DEPLOY_START it01 id=$dep1Id"
    $done1 = Wait-DeployLive $It01.Id $dep1Id
    if ((Get-DeployStatus $done1) -ne 'live') { throw "it01_deploy_not_live status=$(Get-DeployStatus $done1)" }
    if ((Get-DeployCommitId $done1) -ne $AuthorizedShaIt01) { throw 'it01_commit_mismatch' }
    if (-not $SkipHealthWait) {
      Start-Sleep -Seconds 8
      Assert-HealthDeps $It01.Health 'it01'
    }
    Write-Safe 'STAGE=it01_deploy GO=PASS'

    Write-Safe 'STAGE=it02_deploy_only'
    $live2Before = Get-LiveCommit $It02.Id
    if ($live2Before -ne $AuthorizedShaIt02) {
      throw "it02_live_sha_mismatch_before expected=$AuthorizedShaIt02 got=$live2Before"
    }
    $payload2 = @{ deployMode = 'deploy_only' } | ConvertTo-Json
    $created2 = Get-Json POST "https://api.render.com/v1/services/$($It02.Id)/deploys" $payload2
    $dep2 = Get-RenderDeploy -Object $created2
    $dep2Id = Get-DeployId $dep2
    Write-Safe "DEPLOY_START it02 id=$dep2Id mode=deploy_only"
    $done2 = Wait-DeployLive $It02.Id $dep2Id
    if ((Get-DeployStatus $done2) -ne 'live') { throw "it02_deploy_not_live status=$(Get-DeployStatus $done2)" }
    if ((Get-LiveCommit $It02.Id) -ne $AuthorizedShaIt02) {
      throw "it02_sha_must_remain_$AuthorizedShaIt02"
    }
    if (-not $SkipHealthWait) {
      Start-Sleep -Seconds 8
      Assert-HealthDeps $It02.Health 'it02'
    }
    Write-Safe 'STAGE=it02_deploy_only GO=PASS'
  }

  if ($Resume) {
    Write-Safe 'STAGE=resume_no_env_rewrite'
    Assert-It01EnvConfigured $env1 -ExpectSecretsPresent
    Assert-WorkerFlagsDisabled $env1 'it01_resume'
    Assert-WorkerFlagsDisabled $env2 'it02_resume'
    Invoke-StripePrecheckDisabledWebhook
    Write-Safe 'STAGE=precheck GO=PASS'

    Write-Safe 'STAGE=it01_resume'
    $recent1 = Get-RecentDeploys $It01.Id 12
    $plan1 = Get-It01ResumePlan -Deploys $recent1 -AuthorizedSha $AuthorizedShaIt01
    Write-Safe "IT01_RESUME_PLAN action=$($plan1.Action) detail=$($plan1.Detail) deployId=$($plan1.DeployId)"

    if ($plan1.Action -eq 'blocked_ambiguous') {
      throw 'DEPLOY_OUTCOME_UNKNOWN: no auto-retry; inspeccionar Dashboard y re-lanzar -Resume cuando el estado sea claro'
    }
    elseif ($plan1.Action -eq 'verify_live') {
      Write-Safe 'IT01_ALREADY_LIVE=1 redeploy=0'
      if (-not $SkipHealthWait) { Assert-HealthDeps $It01.Health 'it01' }
    }
    elseif ($plan1.Action -eq 'wait') {
      $done1 = Wait-DeployLive $It01.Id ([string]$plan1.DeployId)
      if ((Get-DeployStatus $done1) -ne 'live') { throw "it01_resume_not_live status=$(Get-DeployStatus $done1)" }
      if ((Get-DeployCommitId $done1) -ne $AuthorizedShaIt01) { throw 'it01_resume_commit_mismatch' }
      if (-not $SkipHealthWait) {
        Start-Sleep -Seconds 8
        Assert-HealthDeps $It01.Health 'it01'
      }
    }
    elseif ($plan1.Action -eq 'request_one') {
      Write-Safe 'IT01_REQUEST_ONE=1 (no prior valid deploy found)'
      $payload1 = @{ commitId = $AuthorizedShaIt01; clearCache = 'do_not_clear' } | ConvertTo-Json
      $created1 = Get-Json POST "https://api.render.com/v1/services/$($It01.Id)/deploys" $payload1
      $dep1 = Get-RenderDeploy -Object $created1
      $dep1Id = Get-DeployId $dep1
      Write-Safe "DEPLOY_START it01 id=$dep1Id"
      $done1 = Wait-DeployLive $It01.Id $dep1Id
      if ((Get-DeployStatus $done1) -ne 'live') { throw "it01_deploy_not_live status=$(Get-DeployStatus $done1)" }
      if ((Get-DeployCommitId $done1) -ne $AuthorizedShaIt01) { throw 'it01_commit_mismatch' }
      if (-not $SkipHealthWait) {
        Start-Sleep -Seconds 8
        Assert-HealthDeps $It01.Health 'it01'
      }
    }
    else {
      throw "it01_resume_action_unknown $($plan1.Action)"
    }
    Write-Safe 'STAGE=it01_resume GO=PASS'

    Write-Safe 'STAGE=it02_resume'
    $recent2 = Get-RecentDeploys $It02.Id 12
    $plan2 = Get-It02AdoptionPlan -Deploys $recent2 -AuthorizedSha $AuthorizedShaIt02
    Write-Safe "IT02_RESUME_PLAN action=$($plan2.Action) detail=$($plan2.Detail)"
    if ($plan2.Action -eq 'blocked') { throw $plan2.Detail }
    elseif ($plan2.Action -eq 'wait') {
      $done2 = Wait-DeployLive $It02.Id ([string]$plan2.DeployId)
      if ((Get-DeployStatus $done2) -ne 'live') { throw "it02_resume_not_live" }
      if ((Get-LiveCommit $It02.Id) -ne $AuthorizedShaIt02) { throw 'it02_sha_drift' }
      if (-not $SkipHealthWait) {
        Start-Sleep -Seconds 8
        Assert-HealthDeps $It02.Health 'it02'
      }
    }
    elseif ($plan2.Action -eq 'skip_verify') {
      Write-Safe 'IT02_DEPLOY_SKIP=1 (recent live same SHA; env adoption assumed)'
      if (-not $SkipHealthWait) { Assert-HealthDeps $It02.Health 'it02' }
      if ((Get-LiveCommit $It02.Id) -ne $AuthorizedShaIt02) { throw 'it02_sha_drift' }
    }
    elseif ($plan2.Action -eq 'deploy_only') {
      $payload2 = @{ deployMode = 'deploy_only' } | ConvertTo-Json
      $created2 = Get-Json POST "https://api.render.com/v1/services/$($It02.Id)/deploys" $payload2
      $dep2 = Get-RenderDeploy -Object $created2
      $dep2Id = Get-DeployId $dep2
      Write-Safe "DEPLOY_START it02 id=$dep2Id mode=deploy_only"
      $done2 = Wait-DeployLive $It02.Id $dep2Id
      if ((Get-DeployStatus $done2) -ne 'live') { throw "it02_deploy_not_live status=$(Get-DeployStatus $done2)" }
      if ((Get-LiveCommit $It02.Id) -ne $AuthorizedShaIt02) {
        throw "it02_sha_must_remain_$AuthorizedShaIt02"
      }
      if (-not $SkipHealthWait) {
        Start-Sleep -Seconds 8
        Assert-HealthDeps $It02.Health 'it02'
      }
    }
    else {
      throw "it02_resume_action_unknown $($plan2.Action)"
    }
    Write-Safe 'STAGE=it02_resume GO=PASS'
  }

  Invoke-PostVerify $svc1 $svc2
  # En resume/execute de esta ventana: no activar webhook automáticamente
  if ($Resume) {
    Write-Safe 'STAGE=webhook_pause SKIPPED (resume: mantener E9 disabled hasta GO post_verify manual)'
  } else {
    Invoke-WebhookPauseIfNeeded
  }

  Write-Safe 'E9_7_GROUPED_DEPLOY=DONE'
  Write-Safe 'REVOKE_drinkquest_test=NO_GO_until_session_evidence'
  Write-Safe 'STRIPE_EXECUTE=NO_GO_until_webhook_manual_enable'
}
catch {
  Write-Safe ("FAIL: " + $_.Exception.Message)
  Write-Safe 'RECOVERY=usar -Resume; no restaurar drinkquest_test; no auto-retry si outcome desconocido'
  throw
}
finally {
  Clear-DeployAuth
  Write-Safe 'finally: deploy_auth_cleared secrets_not_printed=1'
}
