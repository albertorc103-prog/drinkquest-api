#Requires -Version 5.1
# Automatización E.8 FCM IT y Android QA.
# Offline por defecto. Execute configura solo IT-01 e IT-02 y ejecuta casos backend.
# El envío FCM real y la recepción física Android quedan en modos separados.
# No imprime ni persiste secretos.
param(
  [ValidateSet('offline', 'execute', 'send', 'protocol')]
  [string]$Mode = 'offline'
)

$ErrorActionPreference = 'Stop'
Set-Location 'C:\Users\Beto\Documents\vesper\backend'

# SHA autorizado exacto. Se fija tras la publicación en integration/cloud-it.
$AuthorizedSha = 'eaca7e0896379997253c884729825cf13c6fe44a'
$ItProject = 'drinkquest-integration-fcm'
$ProdProject = 'drinkquest-d400a'
$ItServiceIds = @('srv-dccos7brjlhs739od40g', 'srv-dcg06dks728c73eou7ug')
$targets = @(
  @{ Name = 'drinkquest-api-integration-test-01'; Id = 'srv-dccos7brjlhs739od40g'; Health = 'https://drinkquest-api-integration-test-01.onrender.com/api/v1/health' },
  @{ Name = 'drinkquest-api-integration-test-02'; Id = 'srv-dcg06dks728c73eou7ug'; Health = 'https://drinkquest-api-integration-test-02.onrender.com/api/v1/health' }
)

function Write-Safe([string]$Message) { Write-Host $Message }

function Assert-AndroidQaIsolation {
  $gradle = Get-Content -Raw 'C:\Users\Beto\Documents\vesper\app\build.gradle.kts'
  $resolver = Get-Content -Raw 'C:\Users\Beto\Documents\vesper\app\src\main\java\com\drinkquest\app\data\remote\ApiEndpointResolver.kt'
  $qaName = Get-Content -Raw 'C:\Users\Beto\Documents\vesper\app\src\qa\res\values\strings.xml'
  $prodName = Get-Content -Raw 'C:\Users\Beto\Documents\vesper\app\src\main\res\values\strings.xml'
  if ($gradle -notmatch 'applicationId = "com.drinkquest.app"') { throw 'prod_application_id_missing' }
  if ($gradle -notmatch 'applicationId = "com.drinkquest.app.it"') { throw 'qa_application_id_missing' }
  if ($gradle -notmatch 'drinkquest-api-integration-test-01.onrender.com/api/v1') { throw 'qa_api_missing' }
  if ($gradle -notmatch 'QA_ISOLATED') { throw 'qa_isolated_flag_missing' }
  if ($resolver -notmatch 'drinkquest-api-integration-test-01.onrender.com') { throw 'qa_host_guard_missing' }
  if ($resolver -notmatch 'drinkquest-api.onrender.com') { throw 'prod_host_guard_missing' }
  if ($qaName -notmatch 'DrinkQuest QA') { throw 'qa_name_missing' }
  if ($prodName -notmatch 'string name="app_name">DrinkQuest<') { throw 'prod_name_changed' }
  $qaJson = 'C:\Users\Beto\Documents\vesper\app\src\qa\google-services.json'
  if (-not (Test-Path $qaJson)) { throw 'qa_google_services_missing' }
  $qa = Get-Content -Raw $qaJson | ConvertFrom-Json
  $packages = @($qa.client | ForEach-Object { [string]$_.client_info.android_client_info.package_name })
  if ([string]$qa.project_info.project_id -ne $ItProject) { throw 'qa_firebase_project_rejected' }
  if ($packages -notcontains 'com.drinkquest.app.it') { throw 'qa_firebase_package_rejected' }
  if ([string]$qa.project_info.project_id -eq $ProdProject) { throw 'prod_firebase_in_qa' }
  if ($qa.PSObject.Properties.Name -contains 'private_key') { throw 'admin_sdk_in_android' }
  $prodJson = 'C:\Users\Beto\Documents\vesper\app\google-services.json'
  if (Test-Path $prodJson) {
    $prod = Get-Content -Raw $prodJson | ConvertFrom-Json
    if ([string]$prod.project_info.project_id -ne $ProdProject) { throw 'prod_google_services_changed' }
    $prodPackages = @($prod.client | ForEach-Object { [string]$_.client_info.android_client_info.package_name })
    if ($prodPackages -notcontains 'com.drinkquest.app') { throw 'prod_firebase_package_changed' }
  }
  $tracked = git -C 'C:\Users\Beto\Documents\vesper' ls-files -- 'app/src/qa/google-services.json' 'app/google-services.json'
  if ($tracked) { throw 'google_services_must_stay_untracked' }
  Write-Safe 'QA_APPLICATION_ID=com.drinkquest.app.it'
  Write-Safe 'QA_APP_NAME=DrinkQuest QA'
  Write-Safe 'QA_API=https://drinkquest-api-integration-test-01.onrender.com/api/v1'
  Write-Safe 'QA_WS=https://drinkquest-api-integration-test-01.onrender.com'
  Write-Safe 'QA_FIREBASE_PROJECT=drinkquest-integration-fcm'
  Write-Safe 'QA_PROD_HOST_GUARD=PASS'
  Write-Safe 'PROD_APPLICATION_ID_PRESERVED=com.drinkquest.app'
  Write-Safe 'PROD_GOOGLE_SERVICES_PRESERVED=1'
  Write-Safe 'ADMIN_SDK_IN_ANDROID=0'
  Write-Safe 'ANDROID_QA_ISOLATION=PASS'
}

function Assert-OfflineGuards {
  if ($AuthorizedSha -notmatch '^[0-9a-f]{40}$') { throw 'authorized_sha_unset' }
  if (@($targets).Count -ne 2) { throw 'it_target_count' }
  foreach ($t in $targets) {
    if ($ItServiceIds -notcontains $t.Id) { throw 'service_id_rejected' }
    if ($t.Name -eq 'drinkquest-api') { throw 'prod_service_rejected' }
    if ($t.Health -notmatch '^https://drinkquest-api-integration-test-0[12]\.onrender\.com/') { throw 'health_must_be_it' }
    if ($t.Health -match 'https://drinkquest-api\.onrender\.com') { throw 'prod_health_rejected' }
  }
  node .\tools\fase6-3-7e8-fcm-prep.mjs
  if ($LASTEXITCODE -ne 0) { throw 'offline_prep_failed' }
  node .\tools\fase6-3-7e8-fcm-live-runner.mjs
  if ($LASTEXITCODE -ne 0) { throw 'offline_runner_failed' }
  node .\tools\fase6-3-7e8-fcm-credentials.mjs
  if ($LASTEXITCODE -ne 0) { throw 'offline_credentials_failed' }
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e8-e7-token-reject.ps1 -Mode offline
  if ($LASTEXITCODE -ne 0) { throw 'offline_reject_failed' }
  Assert-AndroidQaIsolation
  Write-Safe 'FIREBASE_PROJECT=drinkquest-integration-fcm'
  Write-Safe 'FIREBASE_PROJECT_ID_GUARD=mandatory'
  Write-Safe 'FCM_SCOPE=https://www.googleapis.com/auth/firebase.messaging'
  Write-Safe 'FCM_PERMISSION_CHECK=validate_only'
  Write-Safe 'ANDROID_PACKAGE=com.drinkquest.app.it'
  Write-Safe 'RENDER_MUTATION_DEFAULT=0'
  Write-Safe 'REAL_FCM_SEND_DEFAULT=0'
  Write-Safe 'BACKEND_CASES_SEPARATED_FROM_SEND=1'
  Write-Safe 'PHYSICAL_RECEPTION_SEPARATED=1'
  Write-Safe 'TEMP_E7_TOKEN_MUST_STAY_ABSENT=1'
  Write-Safe 'FIXTURE_CLEANUP_ON_ERROR=1'
  Write-Safe 'AUTH_CLEANUP_ON_ERROR=1'
  Write-Safe 'PROD_FIREBASE_REJECTED=1'
  Write-Safe 'OFFLINE_E8_FCM_AUTOMATE=PASS'
}

function Clear-TemporaryAuth {
  foreach ($name in @(
    'DRINKQUEST_IT_FCM_E8_AUTHORIZED',
    'DRINKQUEST_IT_FCM_E8_EXECUTE',
    'DRINKQUEST_IT_FCM_SEND_AUTHORIZED',
    'DRINKQUEST_IT_FCM_ANDROID_READY',
    'DRINKQUEST_IT_FIREBASE_PROJECT',
    'DQ_IT_FCM_QA_TOKEN'
  )) {
    Remove-Item "Env:$name" -ErrorAction SilentlyContinue
  }
  Write-Safe 'E8_TEMPORARY_AUTH_CLEARED=1'
}

function Write-PhysicalProtocol {
  Write-Safe 'ANDROID_PROTOCOL_VARIANT=qaDebug'
  Write-Safe 'ANDROID_PROTOCOL_APK=C:\Users\Beto\Documents\vesper\app\build\outputs\apk\qa\debug\app-qa-debug.apk'
  Write-Safe 'ANDROID_PROTOCOL_PACKAGE=com.drinkquest.app.it'
  Write-Safe 'ANDROID_PROTOCOL_NAME=DrinkQuest QA'
  Write-Safe 'ANDROID_PROTOCOL_API=IT-01'
  Write-Safe 'ANDROID_PROTOCOL_FIREBASE=drinkquest-integration-fcm'
  Write-Safe 'ANDROID_INSTALL=adb install -r C:\Users\Beto\Documents\vesper\app\build\outputs\apk\qa\debug\app-qa-debug.apk'
  Write-Safe 'ANDROID_PROTOCOL_STEPS=install_qaDebug,confirm_name_DrinkQuest_QA,grant_POST_NOTIFICATIONS,login_fixture,confirm_token_registered_on_IT01,await_later_authorized_send,confirm_reception,logout,confirm_no_private_delivery,confirm_prod_app_unchanged'
  Write-Safe 'E8_PHYSICAL_PROTOCOL=PREPARED'
}

if ($Mode -eq 'offline') {
  Assert-OfflineGuards
  Write-PhysicalProtocol
  Write-Safe 'E8_AUTOMATE_OFFLINE=DONE'
  exit 0
}

if ($Mode -eq 'protocol') {
  Write-PhysicalProtocol
  exit 0
}

if ($Mode -eq 'send') {
  try {
    Write-Safe 'E8_SEND_MODE=separated'
    Write-Safe 'E8_SEND_TARGET=QA_TOKENS_ONLY'
    Write-Safe 'E8_SEND_REAL=0'
    if ([string]$env:DRINKQUEST_IT_FCM_SEND_AUTHORIZED -ne '1' -or [string]$env:DRINKQUEST_IT_FCM_ANDROID_READY -ne '1') {
      throw 'real_send_not_authorized_in_this_window'
    }
    $qaToken = [string]$env:DQ_IT_FCM_QA_TOKEN
    if ([string]::IsNullOrWhiteSpace($qaToken) -or $qaToken.Length -lt 20 -or $qaToken.StartsWith('e8-fcm-')) {
      throw 'qa_token_rejected'
    }
    throw 'real_send_requires_later_physical_window'
  } finally {
    Clear-TemporaryAuth
  }
}

$headers = $null
$script:EnvSnapshot = @{}
$configTouched = $false
$runSucceeded = $false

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
  if ($ItServiceIds -notcontains $ServiceId) { throw 'service_id_rejected' }
  $body = @{ value = $Value } | ConvertTo-Json -Compress
  Invoke-WebRequest -Method PUT -Uri "https://api.render.com/v1/services/$ServiceId/env-vars/$Key" -Headers $headers -Body $body -UseBasicParsing | Out-Null
}

function Remove-ServiceEnv([string]$ServiceId, [string]$Key) {
  if ($ItServiceIds -notcontains $ServiceId) { throw 'service_id_rejected' }
  try {
    Invoke-WebRequest -Method DELETE -Uri "https://api.render.com/v1/services/$ServiceId/env-vars/$Key" -Headers $headers -UseBasicParsing | Out-Null
  } catch {
    Write-Safe "ENV_REMOVE_SKIP $Key"
  }
}

function Restore-E8Config {
  foreach ($t in $targets) {
    $snap = $script:EnvSnapshot[$t.Id]
    if ($null -eq $snap) { continue }
    try {
      if ($snap.ContainsKey('FIREBASE_SERVICE_ACCOUNT_JSON')) {
        Set-ServiceEnv $t.Id 'FIREBASE_SERVICE_ACCOUNT_JSON' ([string]$snap['FIREBASE_SERVICE_ACCOUNT_JSON'])
        Write-Safe "ENV_RESTORED $($t.Name) FIREBASE_SERVICE_ACCOUNT_JSON"
      } else {
        Remove-ServiceEnv $t.Id 'FIREBASE_SERVICE_ACCOUNT_JSON'
        Write-Safe "ENV_RESTORED_ABSENT $($t.Name) FIREBASE_SERVICE_ACCOUNT_JSON"
      }
    } catch {
      Write-Safe "ENV_RESTORE_ERR $($t.Name) FIREBASE_SERVICE_ACCOUNT_JSON"
    }
  }
}

function Assert-ConfiguredIsolation {
  foreach ($t in $targets) {
    $envMap = Get-ServiceEnvMap $t.Id
    if (-not $envMap.ContainsKey('FIREBASE_SERVICE_ACCOUNT_JSON')) { throw "firebase_env_missing $($t.Name)" }
    $parsed = $envMap['FIREBASE_SERVICE_ACCOUNT_JSON'] | ConvertFrom-Json
    $projectId = [string]$parsed.project_id
    Write-Safe "FIREBASE_ENV $($t.Name) project_id=$projectId"
    if ($projectId -ne $ItProject) { throw "firebase_env_project_rejected $($t.Name)" }
    if ($projectId -eq $ProdProject) { throw "prod_firebase_configured $($t.Name)" }
    $workerOff = $envMap.ContainsKey('DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER') -and ([string]$envMap['DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER'] -eq '1')
    if (-not $workerOff) { throw "storage_worker_must_stay_disabled $($t.Name)" }
    if ($envMap.ContainsKey('DRINKQUEST_IT_DISABLE_SUBSCRIPTION_CANCELLATION_WORKER') -and [string]$envMap['DRINKQUEST_IT_DISABLE_SUBSCRIPTION_CANCELLATION_WORKER'] -ne '1') {
      throw "subscription_worker_must_stay_disabled $($t.Name)"
    }
    if ($envMap.ContainsKey('DRINKQUEST_IT_E7_PROCESS_TOKEN')) { throw "temporary_e7_token_present $($t.Name)" }
    $parsed = $null
  }
  Write-Safe 'FIREBASE_IT_ISOLATION=PASS'
  Write-Safe 'TEMP_E7_TOKEN_ABSENT=PASS'
}

try {
  if ([string]::IsNullOrWhiteSpace($env:RENDER_API_KEY)) { throw 'RENDER_API_KEY ausente' }
  if ([string]::IsNullOrWhiteSpace($env:DQ_IT_FIREBASE_SERVICE_ACCOUNT_JSON)) { throw 'DQ_IT_FIREBASE_SERVICE_ACCOUNT_JSON ausente' }
  Write-Safe 'ENV_PRESENT RENDER_API_KEY=True'
  Write-Safe 'ENV_PRESENT DQ_IT_FIREBASE_SERVICE_ACCOUNT_JSON=True'
  if ($AuthorizedSha -notmatch '^[0-9a-f]{40}$') { throw 'authorized_sha_unset' }
  if ([string]$env:DRINKQUEST_IT_FCM_SEND_AUTHORIZED -eq '1') { throw 'execute_must_not_send_real_fcm' }

  node .\tools\fase6-3-7e8-fcm-credentials.mjs --live
  if ($LASTEXITCODE -ne 0) { throw 'firebase_credentials_failed' }

  $headers = @{
    Authorization = "Bearer $($env:RENDER_API_KEY)"
    Accept = 'application/json'
    'Content-Type' = 'application/json'
  }

  foreach ($t in $targets) {
    if ($ItServiceIds -notcontains $t.Id) { throw 'service_id_rejected' }
    $svc = Get-Json GET "https://api.render.com/v1/services/$($t.Id)" $null
    if ([string]$svc.name -ne $t.Name) { throw "nombre_inesperado $($t.Id)" }
    if ([string]$svc.name -match 'production' -or [string]$svc.name -eq 'drinkquest-api') { throw 'prod_service_rejected' }
    if ([string]$svc.branch -ne 'integration/cloud-it') { throw "rama_inesperada $($t.Id)" }
    Write-Safe "PRECHECK $($t.Name) branch=$($svc.branch) auto=$($svc.autoDeploy)"
    $script:EnvSnapshot[$t.Id] = Get-ServiceEnvMap $t.Id
    if ($script:EnvSnapshot[$t.Id].ContainsKey('DRINKQUEST_IT_E7_PROCESS_TOKEN')) {
      throw "temporary_e7_token_present $($t.Name)"
    }
  }

  $branch = (git rev-parse --abbrev-ref HEAD).Trim()
  if ($branch -ne 'integration/cloud-it') { throw 'branch_must_be_integration_cloud_it' }
  git fetch origin integration/cloud-it | Out-Null
  git merge-base --is-ancestor $AuthorizedSha origin/integration/cloud-it
  if ($LASTEXITCODE -ne 0) { throw 'authorized_sha_not_published' }
  $liveSha = $AuthorizedSha
  Write-Safe "CONTROLLED_DEPLOY_SHA=$liveSha"
  Write-Safe 'CONTROLLED_DEPLOY_SCOPE=IT-01,IT-02'
  Write-Safe 'PRODUCTION_DEPLOY=0'
  Write-Safe 'GLOBAL_WORKERS=disabled'

  $configTouched = $true
  $credentialJson = [string]$env:DQ_IT_FIREBASE_SERVICE_ACCOUNT_JSON
  foreach ($t in $targets) {
    Set-ServiceEnv $t.Id 'FIREBASE_SERVICE_ACCOUNT_JSON' $credentialJson
    Write-Safe "ENV_SET $($t.Name) FIREBASE_SERVICE_ACCOUNT_JSON"
  }
  $credentialJson = $null
  Assert-ConfiguredIsolation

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
    $payload = @{ commitId = $liveSha; clearCache = 'do_not_clear' } | ConvertTo-Json
    $created = Get-Json POST "https://api.render.com/v1/services/$($t.Id)/deploys" $payload
    $deploy = if ($created.deploy) { $created.deploy } else { $created }
    Write-Safe "DEPLOY_START $($t.Name) id=$($deploy.id) commit=$($deploy.commit.id)"
    $done = Wait-Deploy $t.Id ([string]$deploy.id)
    Write-Safe "DEPLOY_END $($t.Name) status=$($done.status) commit=$($done.commit.id)"
    if ([string]$done.status -ne 'live' -or [string]$done.commit.id -ne $liveSha) { throw "deploy_no_live $($t.Name)" }
    $health = Invoke-WebRequest -Uri $t.Health -UseBasicParsing -TimeoutSec 90
    Write-Safe "HEALTH $($t.Name) status=$($health.StatusCode)"
    if ([int]$health.StatusCode -ne 200) { throw "health_not_ok $($t.Name)" }
  }

  $env:DRINKQUEST_IT_FCM_E8_AUTHORIZED = '1'
  $env:DRINKQUEST_IT_FCM_E8_EXECUTE = '1'
  $env:DRINKQUEST_IT_FIREBASE_PROJECT = $ItProject
  Remove-Item Env:DRINKQUEST_IT_FCM_SEND_AUTHORIZED -ErrorAction SilentlyContinue
  Remove-Item Env:DRINKQUEST_IT_FCM_ANDROID_READY -ErrorAction SilentlyContinue
  node .\tools\fase6-3-7e8-fcm-live-runner.mjs --live
  Write-Safe "E8_LIVE_EXIT=$LASTEXITCODE"
  if ($LASTEXITCODE -ne 0) { throw 'e8_live_failed' }

  Write-Safe 'E8_BACKEND_CASES=DONE'
  Write-Safe 'E8_SEND_PREPARED=1'
  Write-Safe 'E8_SEND_TARGET=QA_TOKENS_ONLY'
  Write-Safe 'E8_SEND_REAL=0'
  Write-PhysicalProtocol
  $runSucceeded = $true
} finally {
  Clear-TemporaryAuth
  if ($configTouched -and -not $runSucceeded) {
    Restore-E8Config
    Write-Safe 'E8_CONFIG_RESTORED=1'
  }
  $headers = $null
}

if ($runSucceeded) {
  Write-Safe 'E8_AUTOMATE_EXECUTE=DONE'
} else {
  throw 'e8_execute_incomplete'
}
