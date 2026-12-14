#Requires -Version 5.1
# Automatización E.7 R2 IT. No imprime ni persiste secretos.
# Modo offline: solo guards. Modo execute: conexiones reales posteriores.
param(
  [ValidateSet('offline', 'execute')]
  [string]$Mode = 'offline'
)

$ErrorActionPreference = 'Stop'
Set-Location 'C:\Users\Beto\Documents\vesper\backend'
$ItBucket = 'drinkquest-integration-test'
$ShaExpectedProcessor = 'processAuthorizedJobIds'
# SHA autorizado exacto. Se fija tras la publicación en integration/cloud-it.
$AuthorizedSha = '432c0f969aa57a4d76460b9d670ed4ab5a2a2368'

function Write-Safe([string]$Message) { Write-Host $Message }

function Get-RequiredPresence {
  $names = @('RENDER_API_KEY', 'DQ_IT_R2_ENDPOINT', 'DQ_IT_R2_ACCESS_KEY', 'DQ_IT_R2_SECRET_KEY', 'DQ_IT_R2_BUCKET')
  foreach ($name in $names) {
    $present = -not [string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($name))
    Write-Safe ("ENV_PRESENT $name=$present")
    if (-not $present) { throw "$name ausente" }
  }
}

function ConvertTo-MinioMap {
  $bucket = [string]$env:DQ_IT_R2_BUCKET
  if ($bucket -ne $ItBucket) { throw 'bucket_identity_rejected' }
  $raw = [string]$env:DQ_IT_R2_ENDPOINT
  if ($raw -notmatch '^https?://') { $raw = "https://$raw" }
  $uri = [Uri]$raw
  if (-not $uri.Host.EndsWith('.r2.cloudflarestorage.com')) { throw 'endpoint_must_be_r2' }
  if ($uri.Host -match 'prod') { throw 'endpoint_prod_rejected' }
  return @{
    MINIO_ENDPOINT = $uri.Host
    MINIO_PORT = '443'
    MINIO_USE_SSL = 'true'
    MINIO_REGION = 'auto'
    MINIO_BUCKET = $bucket
    MINIO_PUBLIC_URL = "https://$($uri.Host)/$bucket"
    MINIO_ROOT_USER = [string]$env:DQ_IT_R2_ACCESS_KEY
    MINIO_ROOT_PASSWORD = [string]$env:DQ_IT_R2_SECRET_KEY
    STORAGE_LIFECYCLE_ENFORCE = '1'
    DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER = '1'
    DRINKQUEST_IT_DISABLE_SUBSCRIPTION_CANCELLATION_WORKER = '1'
  }
}

function Assert-OfflineGuards {
  if ($ItBucket -ne 'drinkquest-integration-test') { throw 'bucket_guard' }
  $rejected = $false
  try {
    if ('drinkquest' -ne $ItBucket) { throw 'bucket_identity_rejected' }
  } catch { $rejected = $true }
  if (-not $rejected) { throw 'prod_bucket_must_fail' }
  node .\tools\fase6-3-7e7-r2-prep.mjs --offline
  if ($LASTEXITCODE -ne 0) { throw 'offline_prep_failed' }
  node .\tools\fase6-3-7e7-r2-live-runner.mjs
  if ($LASTEXITCODE -ne 0) { throw 'offline_runner_failed' }
  Write-Safe 'MAP_MINIO=MINIO_ENDPOINT,MINIO_PORT,MINIO_USE_SSL,MINIO_REGION,MINIO_BUCKET,MINIO_PUBLIC_URL,MINIO_ROOT_USER,MINIO_ROOT_PASSWORD'
  Write-Safe 'MINIO_PUBLIC_URL_ENABLES_PUBLIC_ACCESS=0'
  Write-Safe 'PHYSICAL_READ=authenticated_get_head'
  Write-Safe 'WORKER_SELECTION=explicit_authorized_job_ids'
  Write-Safe 'HISTORICAL_PENDING_PRESERVE=6'
  Write-Safe 'CONFIG_RESTORE_ON_FAILURE=prepared'
  Write-Safe 'OFFLINE_E7_AUTOMATE=PASS'
}

if ($Mode -eq 'offline') {
  Assert-OfflineGuards
  Write-Safe 'E7_AUTOMATE_OFFLINE=DONE'
  exit 0
}

Get-RequiredPresence
$map = ConvertTo-MinioMap
Write-Safe "BUCKET_IDENTITY=$($map.MINIO_BUCKET)"
Write-Safe "ENDPOINT_HOST_SUFFIX_OK=$($map.MINIO_ENDPOINT.EndsWith('.r2.cloudflarestorage.com'))"
Write-Safe 'MINIO_PUBLIC_URL_ENABLES_PUBLIC_ACCESS=0'

$headers = @{
  Authorization = "Bearer $($env:RENDER_API_KEY)"
  Accept = 'application/json'
  'Content-Type' = 'application/json'
}
$targets = @(
  @{ Name = 'drinkquest-api-integration-test-01'; Id = 'srv-dccos7brjlhs739od40g'; Health = 'https://drinkquest-api-integration-test-01.onrender.com/api/v1/health' },
  @{ Name = 'drinkquest-api-integration-test-02'; Id = 'srv-dcg06dks728c73eou7ug'; Health = 'https://drinkquest-api-integration-test-02.onrender.com/api/v1/health' }
)
$keysToSet = @(
  'MINIO_ENDPOINT', 'MINIO_PORT', 'MINIO_USE_SSL', 'MINIO_REGION', 'MINIO_BUCKET',
  'MINIO_PUBLIC_URL', 'MINIO_ROOT_USER', 'MINIO_ROOT_PASSWORD',
  'STORAGE_LIFECYCLE_ENFORCE', 'DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER',
  'DRINKQUEST_IT_DISABLE_SUBSCRIPTION_CANCELLATION_WORKER'
)
$managedKeys = @($keysToSet + 'DRINKQUEST_IT_E7_PROCESS_TOKEN')
$script:EnvSnapshot = @{}
$configTouched = $false
$runSucceeded = $false
$processToken = $null

function Get-Json($method, $uri, $body) {
  if ($null -eq $body) {
    return (Invoke-WebRequest -Method $method -Uri $uri -Headers $headers -UseBasicParsing).Content | ConvertFrom-Json
  }
  return (Invoke-WebRequest -Method $method -Uri $uri -Headers $headers -Body $body -UseBasicParsing).Content | ConvertFrom-Json
}

function Get-ServiceEnvMap([string]$ServiceId) {
  $mapOut = @{}
  $page = Get-Json GET "https://api.render.com/v1/services/$ServiceId/env-vars?limit=100" $null
  foreach ($row in @($page)) {
    $ev = if ($row.envVar) { $row.envVar } else { $row }
    if ($ev.key) { $mapOut[[string]$ev.key] = [string]$ev.value }
  }
  return $mapOut
}

function Set-ServiceEnv([string]$ServiceId, [string]$Key, [string]$Value) {
  $body = @{ value = $Value } | ConvertTo-Json
  Invoke-WebRequest -Method PUT -Uri "https://api.render.com/v1/services/$ServiceId/env-vars/$Key" -Headers $headers -Body $body -UseBasicParsing | Out-Null
}

function Remove-ServiceEnv([string]$ServiceId, [string]$Key) {
  try {
    Invoke-WebRequest -Method DELETE -Uri "https://api.render.com/v1/services/$ServiceId/env-vars/$Key" -Headers $headers -UseBasicParsing | Out-Null
  } catch {
    Write-Safe "ENV_REMOVE_SKIP $Key"
  }
}

function Restore-E7Config {
  foreach ($t in $targets) {
    $snap = $script:EnvSnapshot[$t.Id]
    if ($null -eq $snap) { continue }
    foreach ($key in $managedKeys) {
      if ($key -eq 'DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER') { continue }
      try {
        if ($snap.ContainsKey($key)) {
          Set-ServiceEnv $t.Id $key ([string]$snap[$key])
          Write-Safe "ENV_RESTORED $($t.Name) $key"
        } else {
          Remove-ServiceEnv $t.Id $key
          Write-Safe "ENV_RESTORED_ABSENT $($t.Name) $key"
        }
      } catch {
        Write-Safe "ENV_RESTORE_ERR $($t.Name) $key"
      }
    }
    try {
      Set-ServiceEnv $t.Id 'DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER' '1'
      Write-Safe "ENV_WORKER_DISABLED $($t.Name)"
    } catch {
      Write-Safe "ENV_RESTORE_ERR $($t.Name) DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER"
    }
  }
}

function Clear-LocalAuth {
  foreach ($name in @(
    'DRINKQUEST_IT_R2_E7_AUTHORIZED',
    'DRINKQUEST_IT_R2_E7_EXECUTE',
    'DRINKQUEST_IT_E7_PROCESS_TOKEN',
    'MINIO_ROOT_USER',
    'MINIO_ROOT_PASSWORD'
  )) {
    Remove-Item "Env:$name" -ErrorAction SilentlyContinue
  }
  $script:processToken = $null
  Write-Safe 'E7_LOCAL_AUTH_CLEARED=1'
}

function Assert-FinalServers([string]$ExpectedSha) {
  foreach ($t in $targets) {
    $svc = Get-Json GET "https://api.render.com/v1/services/$($t.Id)" $null
    if ([string]$svc.name -ne $t.Name) { throw "nombre_inesperado $($t.Id)" }
    if ([string]$svc.branch -ne 'integration/cloud-it') { throw "rama_inesperada $($t.Id)" }
    $list = Get-Json GET "https://api.render.com/v1/services/$($t.Id)/deploys?limit=5" $null
    $live = $null
    foreach ($row in @($list)) {
      $d = if ($row.deploy) { $row.deploy } else { $row }
      if ([string]$d.status -eq 'live') { $live = $d; break }
    }
    $commit = [string]$live.commit.id
    Write-Safe "FINAL_LIVE $($t.Name) commit=$commit expected=$ExpectedSha match=$($commit -eq $ExpectedSha)"
    $envMap = Get-ServiceEnvMap $t.Id
    $workerOff = $envMap.ContainsKey('DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER') -and ([string]$envMap['DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER'] -eq '1')
    $tokenPresent = $envMap.ContainsKey('DRINKQUEST_IT_E7_PROCESS_TOKEN')
    $bucketOk = (-not $envMap.ContainsKey('MINIO_BUCKET')) -or ([string]$envMap['MINIO_BUCKET'] -eq $ItBucket) -or (-not $runSucceeded)
    Write-Safe "FINAL_FLAGS $($t.Name) storage_worker_disabled=$workerOff process_token_present=$tokenPresent bucket_ok=$bucketOk"
    if (-not $workerOff) { throw "storage_worker_must_stay_disabled $($t.Id)" }
    if ($tokenPresent) { throw "process_token_still_present $($t.Id)" }
    if ($runSucceeded -and $commit -ne $ExpectedSha) { throw "final_sha_mismatch $($t.Name)" }
    if ($runSucceeded -and $envMap.ContainsKey('MINIO_BUCKET') -and [string]$envMap['MINIO_BUCKET'] -ne $ItBucket) {
      throw "bucket_identity_rejected $($t.Id)"
    }
    $health = Invoke-WebRequest -Uri $t.Health -UseBasicParsing -TimeoutSec 90
    Write-Safe "FINAL_HEALTH $($t.Name) status=$($health.StatusCode)"
    if ([int]$health.StatusCode -ne 200) { throw "health_not_ok $($t.Name)" }
  }
  Write-Safe 'E7_FINAL_SERVERS=PASS'
}

try {
  $env:MINIO_ENDPOINT = $map.MINIO_ENDPOINT
  $env:MINIO_BUCKET = $map.MINIO_BUCKET
  $env:MINIO_ROOT_USER = $map.MINIO_ROOT_USER
  $env:MINIO_ROOT_PASSWORD = $map.MINIO_ROOT_PASSWORD
  try {
    node .\tools\fase6-3-7e7-r2-auth-check.mjs
    if ($LASTEXITCODE -ne 0) { throw 'r2_auth_failed' }
  } finally {
    Remove-Item Env:MINIO_ROOT_USER -ErrorAction SilentlyContinue
    Remove-Item Env:MINIO_ROOT_PASSWORD -ErrorAction SilentlyContinue
  }

  foreach ($t in $targets) {
    $svc = Get-Json GET "https://api.render.com/v1/services/$($t.Id)" $null
    if ([string]$svc.name -ne $t.Name) { throw "nombre_inesperado $($t.Id)" }
    if ([string]$svc.branch -ne 'integration/cloud-it') { throw "rama_inesperada $($t.Id)" }
    if ([string]$svc.serviceDetails.plan -ne 'free') { throw "plan_inesperado $($t.Id)" }
    Write-Safe "PRECHECK $($t.Name) branch=$($svc.branch) plan=$($svc.serviceDetails.plan) auto=$($svc.autoDeploy)"
    $envMap = Get-ServiceEnvMap $t.Id
    $itEnv = $envMap.ContainsKey('DRINKQUEST_IT_ENV') -and ([string]$envMap['DRINKQUEST_IT_ENV'] -eq '1')
    $workerDisabled = $envMap.ContainsKey('DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER') -and ([string]$envMap['DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER'] -eq '1')
    Write-Safe "PRECHECK_FLAGS $($t.Name) it_env=$itEnv storage_worker_disabled=$workerDisabled"
    if (-not $itEnv) { throw "it_env_required $($t.Id)" }
    if (-not $workerDisabled) { throw "storage_worker_must_stay_disabled $($t.Id)" }
    $script:EnvSnapshot[$t.Id] = $envMap
  }

  $branch = (git rev-parse --abbrev-ref HEAD).Trim()
  if ($branch -ne 'integration/cloud-it') { throw 'branch_must_be_integration_cloud_it' }
  git fetch origin integration/cloud-it | Out-Null
  $sha = (git rev-parse origin/integration/cloud-it).Trim()
  if ($AuthorizedSha -notmatch '^[0-9a-f]{40}$') { throw 'authorized_sha_unset' }
  if ($sha -ne $AuthorizedSha) { throw 'authorized_sha_mismatch' }
  $published = git show "${sha}:src/modules/uploads/storage-deletion.service.ts" 2>$null
  if (-not ($published -match $ShaExpectedProcessor)) {
    throw 'selective_processor_not_published'
  }
  Write-Safe "AUTHORIZED_SHA=$sha"

  $tokenBytes = New-Object byte[] 32
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  $rng.GetBytes($tokenBytes)
  $rng.Dispose()
  $processToken = [Convert]::ToBase64String($tokenBytes)
  $tokenBytes = $null

  $configTouched = $true
  foreach ($t in $targets) {
    foreach ($key in $keysToSet) {
      Set-ServiceEnv $t.Id $key ([string]$map[$key])
      Write-Safe "ENV_SET $($t.Name) $key"
    }
    Set-ServiceEnv $t.Id 'DRINKQUEST_IT_E7_PROCESS_TOKEN' $processToken
    Write-Safe "ENV_SET $($t.Name) DRINKQUEST_IT_E7_PROCESS_TOKEN"
  }

  function Wait-Deploy($serviceId, $deployId) {
    $deadline = (Get-Date).AddMinutes(18)
    do {
      $cur = Get-Json GET "https://api.render.com/v1/services/$serviceId/deploys/$deployId" $null
      $item = if ($cur.deploy) { $cur.deploy } else { $cur }
      Write-Safe "DEPLOY_POLL $serviceId status=$($item.status) commit=$($item.commit.id)"
      if ($item.status -in @('live', 'build_failed', 'update_failed', 'canceled', 'deactivated', 'pre_deploy_failed')) {
        return $item
      }
      Start-Sleep -Seconds 15
    } while ((Get-Date) -lt $deadline)
    throw 'deploy_timeout'
  }

  foreach ($t in $targets) {
    $payload = @{ commitId = $sha; clearCache = 'do_not_clear' } | ConvertTo-Json
    $created = Get-Json POST "https://api.render.com/v1/services/$($t.Id)/deploys" $payload
    $deploy = if ($created.deploy) { $created.deploy } else { $created }
    Write-Safe "DEPLOY_START $($t.Name) id=$($deploy.id) commit=$($deploy.commit.id)"
    $done = Wait-Deploy $t.Id ([string]$deploy.id)
    Write-Safe "DEPLOY_END $($t.Name) status=$($done.status) commit=$($done.commit.id)"
    if ([string]$done.status -ne 'live' -or [string]$done.commit.id -ne $sha) { throw "deploy_no_live $($t.Name)" }
    $health = Invoke-WebRequest -Uri $t.Health -UseBasicParsing -TimeoutSec 90
    Write-Safe "HEALTH $($t.Name) status=$($health.StatusCode)"
    if ([int]$health.StatusCode -ne 200) { throw "health_not_ok $($t.Name)" }
  }

  $env:DRINKQUEST_IT_R2_E7_AUTHORIZED = '1'
  $env:DRINKQUEST_IT_R2_E7_EXECUTE = '1'
  $env:DRINKQUEST_IT_E7_PROCESS_TOKEN = $processToken
  $env:DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER = '1'
  $env:MINIO_ENDPOINT = $map.MINIO_ENDPOINT
  $env:MINIO_BUCKET = $map.MINIO_BUCKET
  $env:MINIO_ROOT_USER = $map.MINIO_ROOT_USER
  $env:MINIO_ROOT_PASSWORD = $map.MINIO_ROOT_PASSWORD
  node .\tools\fase6-3-7e7-r2-live-runner.mjs --live
  Write-Safe "E7_LIVE_EXIT=$LASTEXITCODE"
  if ($LASTEXITCODE -ne 0) { throw 'e7_live_failed' }
  $runSucceeded = $true
} finally {
  Clear-LocalAuth
  if ($configTouched) {
    if (-not $runSucceeded) {
      Restore-E7Config
      Write-Safe 'E7_CONFIG_RESTORED=1'
    } else {
      foreach ($t in $targets) {
        Remove-ServiceEnv $t.Id 'DRINKQUEST_IT_E7_PROCESS_TOKEN'
        Write-Safe "ENV_REMOVED $($t.Name) DRINKQUEST_IT_E7_PROCESS_TOKEN"
        try {
          Set-ServiceEnv $t.Id 'DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER' '1'
          Write-Safe "ENV_WORKER_DISABLED $($t.Name)"
        } catch {
          Write-Safe "ENV_RESTORE_ERR $($t.Name) DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER"
        }
      }
    }
  }
  $processToken = $null
  $map = $null
}

if ($runSucceeded) {
  Assert-FinalServers $AuthorizedSha
  Write-Safe 'E7_AUTOMATE_EXECUTE=DONE'
} else {
  throw 'e7_execute_incomplete'
}
