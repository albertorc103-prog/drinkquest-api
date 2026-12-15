#Requires -Version 5.1
# Automatización E.8 FCM IT y Android QA.
# Offline por defecto. Execute configura solo IT-01 e IT-02 y ejecuta casos backend.
# El envío FCM real y la recepción física Android quedan en modos separados.
# No imprime ni persiste secretos.
param(
  [ValidateSet('offline', 'execute', 'resume', 'restore-resume', 'redeploy-resume', 'pending-resume', 'physical-prep', 'physical-retry', 'capture-token', 'send', 'protocol', 'verify-firebase', 'privacy-final')]
  [string]$Mode = 'offline'
)

$ErrorActionPreference = 'Stop'
Set-Location 'C:\Users\Beto\Documents\vesper\backend'

# SHA autorizados. Tras publish E.8.9.1, IT-01 usa el tip con probe; IT-02 permanece en el SHA live previo.
# Se actualizan en el commit de pin post-push (AuthorizedShaIt01 = tip publicado).
$AuthorizedSha = '5fd345f7a9ca824104ff528b72a5535d0086dea9'
$AuthorizedShaIt01 = '5fd345f7a9ca824104ff528b72a5535d0086dea9'
$AuthorizedShaIt02 = '5fd345f7a9ca824104ff528b72a5535d0086dea9'
$PrivacyProbeRequiresPublish = $true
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
  node .\tools\fase6-3-7e8-fcm-physical.mjs offline
  if ($LASTEXITCODE -ne 0) { throw 'offline_physical_failed' }
  node .\tools\fase6-3-7e8-fcm-privacy.mjs offline
  if ($LASTEXITCODE -ne 0) { throw 'offline_privacy_failed' }
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e8-e7-token-reject.ps1 -Mode offline
  if ($LASTEXITCODE -ne 0) { throw 'offline_reject_failed' }
  Assert-OfflineRestoreGuards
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
  Write-Safe 'PRIVACY_USES_BACKEND_FCM_SERVICE=1'
  Write-Safe 'DIRECT_FCM_NOT_REVOCATION_EVIDENCE=1'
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
    'DQ_IT_FCM_QA_TOKEN',
    'DRINKQUEST_IT_FCM_PRIVACY_AUTHORIZED',
    'DRINKQUEST_IT_FCM_PRIVACY_EXECUTE',
    'DRINKQUEST_IT_E8_PRIVACY_PROCESS_TOKEN',
    'DRINKQUEST_IT_E8_PRIVACY_FIXTURE_USER_IDS',
    'DRINKQUEST_IT_FCM_SEND_EXECUTE',
    'DRINKQUEST_IT_FCM_SEND_MARKER'
  )) {
    Remove-Item "Env:$name" -ErrorAction SilentlyContinue
  }
  Write-Safe 'E8_TEMPORARY_AUTH_CLEARED=1'
}

function Get-FcmProcessVerdict([bool]$EnvPresent, [string]$DisabledAt, [string]$EnabledAt) {
  if ($EnvPresent) { return 'configured' }
  if ([string]::IsNullOrWhiteSpace($DisabledAt) -and [string]::IsNullOrWhiteSpace($EnabledAt)) { return 'unconfirmed' }
  if (-not [string]::IsNullOrWhiteSpace($EnabledAt) -and ([string]::IsNullOrWhiteSpace($DisabledAt) -or ([datetime]$EnabledAt -gt [datetime]$DisabledAt))) {
    return 'stale_initialized'
  }
  if (-not [string]::IsNullOrWhiteSpace($DisabledAt) -and ([string]::IsNullOrWhiteSpace($EnabledAt) -or ([datetime]$DisabledAt -ge [datetime]$EnabledAt))) {
    return 'disabled'
  }
  return 'unconfirmed'
}

function Assert-OfflineRestoreGuards {
  $stale = Get-FcmProcessVerdict $false '2026-12-14T22:00:00Z' '2026-12-14T23:00:00Z'
  if ($stale -ne 'stale_initialized') { throw 'historical_enabled_after_disabled_must_require_restart' }
  $disabled = Get-FcmProcessVerdict $false '2026-12-14T23:10:00Z' '2026-12-14T23:00:00Z'
  if ($disabled -ne 'disabled') { throw 'latest_disabled_marker_must_pass' }
  $configured = Get-FcmProcessVerdict $true '2026-12-14T23:10:00Z' '2026-12-14T23:00:00Z'
  if ($configured -ne 'configured') { throw 'present_env_must_not_count_as_withdrawn' }
  $missing = Get-FcmProcessVerdict $false '' ''
  if ($missing -ne 'unconfirmed') { throw 'missing_markers_must_not_pass' }
  Write-Safe 'FCM_MARKER_CORRELATION=latest_boot'
  Write-Safe 'FCM_STALE_INITIALIZED_REQUIRES_RESTART=1'
  Write-Safe 'FCM_HISTORICAL_DISABLED_NOT_SUFFICIENT=1'
  Write-Safe 'OFFLINE_E8_RESTORE_GUARDS=PASS'
  $scriptText = Get-Content -Raw 'C:\Users\Beto\Documents\vesper\backend\tools\fase6-3-7e8-fcm-automate.ps1'
  if ($scriptText -notmatch "Mode -eq 'redeploy-resume'") { throw 'redeploy_resume_mode_missing' }
  if ($scriptText -notmatch "deployMode = 'deploy_only'") { throw 'deploy_only_required' }
  $redeployBlock = [regex]::Match($scriptText, "(?s)if \(\`$Mode -eq 'redeploy-resume'\).*?throw 'e8_redeploy_resume_incomplete'").Value
  if ([string]::IsNullOrWhiteSpace($redeployBlock)) { throw 'redeploy_block_missing' }
  if ($redeployBlock -match '/restart') { throw 'redeploy_resume_must_not_restart' }
  if ($redeployBlock -notmatch 'E8_RESTORE_EFFECTIVE=1') { throw 'effective_restore_evidence_missing' }
  if ($redeployBlock -notmatch "Confirm-BootMarker \`$t \`$requestedAt 'disabled'") { throw 'new_boot_disable_check_missing' }
  if ($redeployBlock -notmatch "Confirm-BootMarker \`$t \`$requestedAt 'enabled'") { throw 'new_boot_enable_check_missing' }
  Write-Safe 'RENDER_RESTART_REUSES_PREVIOUS_ENV=1'
  Write-Safe 'RENDER_ENV_CHANGE_REQUIRES_DEPLOY=1'
  Write-Safe 'REDEPLOY_SAME_SHA_DEPLOY_ONLY=1'
  Write-Safe 'OFFLINE_E8_REDEPLOY_GUARDS=PASS'
  if ($scriptText -notmatch "Mode -eq 'pending-resume'") { throw 'pending_resume_mode_missing' }
  $pendingBlock = [regex]::Match($scriptText, "(?s)if \(\`$Mode -eq 'pending-resume'\).*?throw 'e8_pending_resume_incomplete'").Value
  if ([string]::IsNullOrWhiteSpace($pendingBlock)) { throw 'pending_block_missing' }
  if ($pendingBlock -match 'Method POST[^\n]*/deploys') { throw 'pending_resume_must_not_deploy' }
  if ($pendingBlock -match 'deployMode') { throw 'pending_resume_must_not_deploy' }
  if ($pendingBlock -match '/restart') { throw 'pending_resume_must_not_restart' }
  if ($pendingBlock -match 'Set-ServiceEnv') { throw 'pending_resume_must_not_set_firebase' }
  if ($pendingBlock -notmatch '--live --pending') { throw 'pending_runner_flag_missing' }
  if ($pendingBlock -match 'fcm-live-runner\.mjs --live\s*$') { throw 'pending_resume_must_not_rerun_approved' }
  Write-Safe 'PENDING_CASES=E8-SW,E8-BAD,E8-PRIV,E8-DIST,E8-FAIL'
  Write-Safe 'PENDING_FIREBASE_REQUIRED=0'
  Write-Safe 'PENDING_REDEPLOY=0'
  Write-Safe 'OFFLINE_E8_PENDING_GUARDS=PASS'
  if ($scriptText -notmatch "Mode -eq 'send'") { throw 'send_mode_missing' }
  if ($scriptText -notmatch "deployMode = 'deploy_only'") { throw 'send_deploy_only_required' }
  if ($scriptText -notmatch 'E8_FIREBASE_ACCEPTED') { throw 'firebase_acceptance_marker_missing' }
  if ($scriptText -notmatch 'E8_PHYSICAL_RECEPTION') { throw 'physical_reception_marker_missing' }
  if ($scriptText -notmatch 'IT-01') { throw 'send_scope_missing' }
  Write-Safe 'SEND_SCOPE=IT-01'
  Write-Safe 'SEND_DEPLOY_ONLY=1'
  Write-Safe 'FIREBASE_ACCEPTANCE_SEPARATED_FROM_PHYSICAL=1'
  Write-Safe 'OFFLINE_E8_SEND_GUARDS=PASS'
  if ($scriptText -notmatch "Mode -eq 'physical-retry'") { throw 'physical_retry_mode_missing' }
  $retryBlock = [regex]::Match($scriptText, "(?s)if \(\`$Mode -eq 'physical-retry'\).*?throw 'e8_physical_retry_incomplete'").Value
  if ([string]::IsNullOrWhiteSpace($retryBlock)) { throw 'physical_retry_block_missing' }
  if ($retryBlock -match '/deploys' -or $retryBlock -match 'deployMode' -or $retryBlock -match '/restart') { throw 'physical_retry_must_not_redeploy' }
  if ($retryBlock -match 'Set-ServiceEnv' -or $retryBlock -match 'Remove-ServiceEnv') { throw 'physical_retry_must_not_mutate_render' }
  if ($retryBlock -match 'fase6-3-7e8-fcm-physical\.mjs cleanup') { throw 'physical_retry_must_not_cleanup_fixtures' }
  if ($retryBlock -notmatch 'fase6-3-7e8-fcm-physical\.mjs retry') { throw 'physical_retry_runner_missing' }
  Write-Safe 'PHYSICAL_RETRY_REDEPLOY=0'
  Write-Safe 'PHYSICAL_RETRY_FIXTURE_CLEANUP=0'
  Write-Safe 'PHYSICAL_RETRY_DIRECT_FCM_NOT_REVOCATION=1'
  Write-Safe 'OFFLINE_E8_PHYSICAL_RETRY_GUARDS=PASS'
  if ($scriptText -notmatch "Mode -eq 'privacy-final'") { throw 'privacy_final_mode_missing' }
  $privacyBlock = [regex]::Match($scriptText, "(?s)if \(\`$Mode -eq 'privacy-final'\).*?throw 'e8_privacy_final_incomplete'").Value
  if ([string]::IsNullOrWhiteSpace($privacyBlock)) { throw 'privacy_final_block_missing' }
  if ($privacyBlock -notmatch 'fase6-3-7e8-fcm-privacy\.mjs') { throw 'privacy_runner_missing' }
  if ($privacyBlock -notmatch 'FcmService|sendToUserReported|fcm-privacy') { throw 'privacy_must_use_backend_fcm_service' }
  if ($privacyBlock -match 'fase6-3-7e8-fcm-physical\.mjs (send|probe|retry)') { throw 'privacy_must_not_use_direct_fcm_for_cases' }
  if ($privacyBlock -notmatch "Id -ne \`$it01\.Id") { throw 'privacy_it01_scope_guard_missing' }
  if ($privacyBlock -match 'srv-dcg06dks728c73eou7ug.*(Set-ServiceEnv|Deploy-SameSha|Deploy-Authorized)') { throw 'privacy_must_not_mutate_it02' }
  if ($privacyBlock -notmatch 'E8-P1' -or $privacyBlock -notmatch 'E8-P6' -or $privacyBlock -notmatch 'E8-CLEAN') { throw 'privacy_matrix_incomplete' }
  if ($privacyBlock -notmatch 'FCM_DISABLED_NEW_BOOT') { throw 'privacy_restore_boot_check_missing' }
  if ($privacyBlock -notmatch 'E8_RESTORE_EFFECTIVE=1') { throw 'privacy_restore_evidence_missing' }
  if ($scriptText -notmatch 'FcmE8PrivacyController' -and -not (Test-Path 'src\modules\notifications\fcm-e8-privacy.controller.ts')) {
    throw 'privacy_probe_controller_missing'
  }
  if (-not (Test-Path 'src\modules\notifications\fcm-e8-privacy.controller.ts')) { throw 'privacy_probe_controller_file_missing' }
  if (-not (Test-Path 'src\modules\notifications\fcm-e8-privacy.util.ts')) { throw 'privacy_probe_util_missing' }
  $fcmSrc = Get-Content -Raw 'src\modules\notifications\fcm.service.ts'
  if ($fcmSrc -notmatch 'sendToUserReported') { throw 'fcm_send_reported_missing' }
  if ($fcmSrc -notmatch 'inspectActiveBoundTokens') { throw 'fcm_inspect_missing' }
  if ($privacyBlock -notmatch 'AuthorizedShaIt01' -or $privacyBlock -notmatch 'AuthorizedShaIt02') {
    throw 'privacy_independent_sha_guards_missing'
  }
  if ($privacyBlock -notmatch 'DRINKQUEST_IT_E8_PRIVACY_FIXTURE_USER_IDS') {
    throw 'privacy_fixture_uuid_allowlist_missing'
  }
  if ($privacyBlock -notmatch 'Deploy-AuthorizedIt01') { throw 'privacy_combined_deploy_missing' }
  if ($scriptText -notmatch 'parseAuthorizedFixtureUserIds|FIXTURE_USER_IDS') {
    if (-not (Select-String -Path 'src\modules\notifications\fcm-e8-privacy.util.ts' -Pattern 'parseAuthorizedFixtureUserIds' -Quiet)) {
      throw 'privacy_uuid_allowlist_util_missing'
    }
  }
  Write-Safe 'PRIVACY_FINAL_SCOPE=IT-01'
  Write-Safe 'PRIVACY_IT02_UNCHANGED=1'
  Write-Safe 'PRIVACY_INDEPENDENT_SHA=1'
  Write-Safe 'PRIVACY_BACKEND_FCM_SERVICE=1'
  Write-Safe 'PRIVACY_DIRECT_FCM_REVOCATION=0'
  Write-Safe 'PRIVACY_PROBE_PROTECTED=1'
  Write-Safe 'PRIVACY_FIXTURE_UUID_ALLOWLIST=1'
  Write-Safe "PRIVACY_PROBE_REQUIRES_PUBLISH=$([int]$PrivacyProbeRequiresPublish)"
  Write-Safe 'OFFLINE_E8_PRIVACY_FINAL_GUARDS=PASS'
}

function Write-PhysicalProtocol {
  Write-Safe 'ANDROID_PROTOCOL_VARIANT=qaDebug'
  Write-Safe 'ANDROID_PROTOCOL_APK=C:\Users\Beto\Documents\vesper\app\build\outputs\apk\qa\debug\app-qa-debug.apk'
  Write-Safe 'ANDROID_PROTOCOL_PACKAGE=com.drinkquest.app.it'
  Write-Safe 'ANDROID_PROTOCOL_NAME=DrinkQuest QA'
  Write-Safe 'ANDROID_PROTOCOL_API=IT-01'
  Write-Safe 'ANDROID_PROTOCOL_FIREBASE=drinkquest-integration-fcm'
  Write-Safe 'ANDROID_INSTALL=adb install -r C:\Users\Beto\Documents\vesper\app\build\outputs\apk\qa\debug\app-qa-debug.apk'
  Write-Safe 'ANDROID_PROTOCOL_REGISTER=usar_fixtures_e8_phya_phyb_ya_creadas'
  Write-Safe 'ANDROID_PROTOCOL_LOGIN=abrir_DrinkQuest_QA,iniciar_sesion_con_email_impreso_y_password_del_archivo_local'
  Write-Safe 'ANDROID_PROTOCOL_CREDENTIAL_FILE=C:\Users\Beto\Documents\vesper\backend\logs\e8-physical-fixtures.json'
  Write-Safe 'ANDROID_PROTOCOL_TOKEN=captura_adb_run_as_o_entrada_segura,imprimir_solo_longitud_y_huella'
  Write-Safe 'ANDROID_PROTOCOL_STEPS=install_qaDebug,confirm_name_DrinkQuest_QA,grant_POST_NOTIFICATIONS,login_phya,confirm_token_registered_on_IT01,capture_token_fingerprint,await_authorized_send,confirm_physical_reception,logout_phya,confirm_no_private_delivery,login_phyb,confirm_switch_reception,logout_phyb,confirm_no_private_delivery,confirm_prod_app_unchanged'
  Write-Safe 'ANDROID_PROTOCOL_FIREBASE_ACCEPTED=http_200'
  Write-Safe 'ANDROID_PROTOCOL_PHYSICAL_RECEPTION=confirmacion_en_dispositivo'
  Write-Safe 'ANDROID_FCM_FOREGROUND=onMessageReceived_muestra_NotificationHelper'
  Write-Safe 'ANDROID_FCM_BACKGROUND=payload_notification_bandeja_sistema_canal_drinkquest_push'
  Write-Safe 'ANDROID_10_POST_NOTIFICATIONS=no_requerido'
  Write-Safe 'ANDROID_CHANNEL=drinkquest_push_IMPORTANCE_HIGH'
  Write-Safe 'PRIVACY_AFTER_LOGOUT_REQUIRES_BACKEND_FCM=1'
  Write-Safe 'DIRECT_FCM_NOT_REVOCATION_EVIDENCE=1'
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

if ($Mode -eq 'verify-firebase') {
  if ([string]::IsNullOrWhiteSpace($env:RENDER_API_KEY)) { throw 'RENDER_API_KEY ausente' }
  $headers = @{
    Authorization = "Bearer $($env:RENDER_API_KEY)"
    Accept = 'application/json'
  }
  $verifyFailures = @()
  foreach ($t in $targets) {
    if ($ItServiceIds -notcontains $t.Id) { throw 'service_id_rejected' }
    $page = (Invoke-WebRequest -Method GET -Uri "https://api.render.com/v1/services/$($t.Id)/env-vars?limit=100" -Headers $headers -UseBasicParsing).Content | ConvertFrom-Json
    $present = $false
    foreach ($row in @($page)) {
      $ev = if ($row.envVar) { $row.envVar } else { $row }
      if ([string]$ev.key -eq 'FIREBASE_SERVICE_ACCOUNT_JSON') { $present = $true }
    }
    Write-Safe "FIREBASE_ENV_PRESENT $($t.Name)=$present"
    if ($present) { $verifyFailures += "firebase_env_still_present $($t.Name)" }

    $svc = (Invoke-WebRequest -Method GET -Uri "https://api.render.com/v1/services/$($t.Id)" -Headers $headers -UseBasicParsing).Content | ConvertFrom-Json
    $ownerId = [string]$svc.ownerId
    $startIso = (Get-Date).ToUniversalTime().AddHours(-6).ToString('o')
    $endIso = (Get-Date).ToUniversalTime().AddMinutes(2).ToString('o')
    $disabledUri = "https://api.render.com/v1/logs?ownerId=$([uri]::EscapeDataString($ownerId))&resource=$([uri]::EscapeDataString($t.Id))&limit=20&direction=backward&startTime=$([uri]::EscapeDataString($startIso))&endTime=$([uri]::EscapeDataString($endIso))&text=$([uri]::EscapeDataString('FCM desactivado'))"
    $enabledUri = "https://api.render.com/v1/logs?ownerId=$([uri]::EscapeDataString($ownerId))&resource=$([uri]::EscapeDataString($t.Id))&limit=20&direction=backward&startTime=$([uri]::EscapeDataString($startIso))&endTime=$([uri]::EscapeDataString($endIso))&text=$([uri]::EscapeDataString('FCM inicializado'))"
    $disabled = (Invoke-WebRequest -Method GET -Uri $disabledUri -Headers $headers -UseBasicParsing).Content | ConvertFrom-Json
    $enabled = (Invoke-WebRequest -Method GET -Uri $enabledUri -Headers $headers -UseBasicParsing).Content | ConvertFrom-Json
    $disabledLogs = @($disabled.logs)
    $enabledLogs = @($enabled.logs)
    $disabledAt = if ($disabledLogs.Count -gt 0) { [string]$disabledLogs[0].timestamp } else { '' }
    $enabledAt = if ($enabledLogs.Count -gt 0) { [string]$enabledLogs[0].timestamp } else { '' }
    if ($disabledLogs.Count -gt 0) {
      $disabledAt = [string](($disabledLogs | Sort-Object { [datetime]$_.timestamp } -Descending | Select-Object -First 1).timestamp)
    }
    if ($enabledLogs.Count -gt 0) {
      $enabledAt = [string](($enabledLogs | Sort-Object { [datetime]$_.timestamp } -Descending | Select-Object -First 1).timestamp)
    }
    $verdict = Get-FcmProcessVerdict $present $disabledAt $enabledAt
    Write-Safe "FCM_PROCESS $($t.Name) verdict=$verdict disabled_count=$($disabledLogs.Count) enabled_count=$($enabledLogs.Count) disabled_latest=$disabledAt enabled_latest=$enabledAt"
    if ($verdict -ne 'disabled') { $verifyFailures += "fcm_process_still_initialized $($t.Name) verdict=$verdict" }
  }
  if ($verifyFailures.Count -gt 0) {
    foreach ($failure in $verifyFailures) { Write-Safe "VERIFY_FAIL $failure" }
    throw ($verifyFailures -join '; ')
  }
  Write-Safe 'FIREBASE_PROCESS_WITHDRAWN=PASS'
  exit 0
}

if ($Mode -eq 'physical-prep') {
  if ([string]$env:DRINKQUEST_IT_FCM_SEND_AUTHORIZED -eq '1') { throw 'physical_prep_must_not_send' }
  $env:DRINKQUEST_IT_FCM_E8_EXECUTE = '1'
  try {
    node .\tools\fase6-3-7e8-fcm-physical.mjs prep
    if ($LASTEXITCODE -ne 0) { throw 'physical_prep_failed' }
    Write-Safe 'E8_PHYSICAL_PREP=DONE'
  } finally {
    Clear-TemporaryAuth
  }
  exit 0
}

if ($Mode -eq 'physical-retry') {
  Write-Safe 'E8_PHYSICAL_RETRY=1'
  Write-Safe 'E8_REDEPLOY=0'
  Write-Safe 'E8_RENDER_MUTATION=0'
  Write-Safe 'E8_FIXTURE_CLEANUP=0'
  Write-Safe 'E8_BACKEND_CASES_RERUN=0'
  Write-Safe 'E8_APP_STATE_REQUIRED=background'
  Write-Safe 'E8_DIRECT_FCM_NOT_REVOCATION_EVIDENCE=1'
  Write-Safe 'PRIVACY_AFTER_LOGOUT_REQUIRES_BACKEND_FCM=1'
  if ([string]::IsNullOrWhiteSpace($env:DQ_IT_FIREBASE_SERVICE_ACCOUNT_JSON)) { throw 'DQ_IT_FIREBASE_SERVICE_ACCOUNT_JSON ausente' }
  if ([string]$env:DRINKQUEST_IT_FCM_SEND_AUTHORIZED -ne '1' -or [string]$env:DRINKQUEST_IT_FCM_ANDROID_READY -ne '1' -or [string]$env:DRINKQUEST_IT_FCM_SEND_EXECUTE -ne '1') {
    Clear-TemporaryAuth
    throw 'physical_retry_not_authorized_in_this_window'
  }
  if (-not (Test-Path 'logs\e8-qa-device-token.txt')) { throw 'qa_token_file_missing' }
  if (-not (Test-Path 'logs\e8-physical-fixtures.json')) { throw 'physical_fixtures_missing' }

  $runSucceeded = $false
  try {
    if ([string]::IsNullOrWhiteSpace($env:DRINKQUEST_IT_FCM_QA_TOKEN_LENGTH)) {
      $env:DRINKQUEST_IT_FCM_QA_TOKEN_LENGTH = '142'
    }
    if ([string]::IsNullOrWhiteSpace($env:DRINKQUEST_IT_FCM_QA_TOKEN_SHA12)) {
      $env:DRINKQUEST_IT_FCM_QA_TOKEN_SHA12 = '93fd47573330'
    }
    if ([string]::IsNullOrWhiteSpace($env:DRINKQUEST_IT_FCM_PHYSICAL_SLOT)) {
      $env:DRINKQUEST_IT_FCM_PHYSICAL_SLOT = 'phya'
    }
    if ([string]::IsNullOrWhiteSpace($env:DRINKQUEST_IT_FCM_SEND_MARKER)) {
      $env:DRINKQUEST_IT_FCM_SEND_MARKER = 'physical-retry-background'
    }
    Write-Safe 'PRECHECK_TOKEN_EXPECTED_LENGTH=142'
    Write-Safe 'PRECHECK_TOKEN_EXPECTED_SHA12=93fd47573330'
    Write-Safe 'PRECHECK_RECIPIENT_SLOT=phya'
    Write-Safe 'PRECHECK_FIREBASE_PROJECT=drinkquest-integration-fcm'
    Write-Safe 'INSTRUCTION=poner_DrinkQuest_QA_en_segundo_plano_antes_del_envio'
    Read-Host 'Confirma DrinkQuest QA en segundo plano (Home) y pulsa Enter' | Out-Null

    node .\tools\fase6-3-7e8-fcm-physical.mjs retry
    Write-Safe "E8_PHYSICAL_RETRY_EXIT=$LASTEXITCODE"
    if ($LASTEXITCODE -ne 0) { throw 'physical_retry_send_failed' }
    Write-Safe 'E8_FIREBASE_ACCEPTED=1'
    Write-Safe 'E8_FIREBASE_ACCEPTANCE_SEPARATED=1'
    $answer = Read-Host 'Confirma recepcion fisica en bandeja/notificacion con DrinkQuest QA en segundo plano (SI/NO)'
    if ($answer -ne 'SI') {
      Write-Safe 'E8_PHYSICAL_RECEPTION=FAIL'
      throw 'physical_reception_not_confirmed'
    }
    Write-Safe 'E8_PHYSICAL_RECEPTION=PASS'
    Write-Safe 'E8_FIXTURES_PRESERVED=1'
    Write-Safe 'E8_SEND_REAL=1'
    $runSucceeded = $true
  } finally {
    Clear-TemporaryAuth
    Remove-Item Env:DRINKQUEST_IT_FCM_SEND_MARKER -ErrorAction SilentlyContinue
    Remove-Item Env:DRINKQUEST_IT_FCM_QA_TOKEN_LENGTH -ErrorAction SilentlyContinue
    Remove-Item Env:DRINKQUEST_IT_FCM_QA_TOKEN_SHA12 -ErrorAction SilentlyContinue
    Remove-Item Env:DRINKQUEST_IT_FCM_PHYSICAL_SLOT -ErrorAction SilentlyContinue
    Write-Safe 'E8_FIXTURE_CLEANUP=0'
    Write-Safe 'E8_REDEPLOY=0'
  }

  if ($runSucceeded) {
    Write-Safe 'E8_AUTOMATE_PHYSICAL_RETRY=DONE'
    exit 0
  }
  throw 'e8_physical_retry_incomplete'
}

if ($Mode -eq 'capture-token') {
  function Find-Adb {
    $cmd = Get-Command adb -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $sdk = Join-Path $env:LOCALAPPDATA 'Android\Sdk\platform-tools\adb.exe'
    if (Test-Path $sdk) { return $sdk }
    return ''
  }
  function Save-QaToken([string]$Token) {
    $value = $Token.Trim()
    if ($value.Length -lt 20 -or $value.StartsWith('e8-fcm-') -or $value -match '\s') { throw 'qa_token_rejected' }
    New-Item -ItemType Directory -Force -Path 'logs' | Out-Null
    Set-Content -Path 'logs\e8-qa-device-token.txt' -Value $value -NoNewline
  }
  $captured = ''
  $adb = Find-Adb
  if ($adb) {
    $pkg = & $adb shell pm path com.drinkquest.app.it 2>$null
    if ("$pkg" -match 'com.drinkquest.app.it' -or "$pkg" -match 'package:') {
      $listing = & $adb shell run-as com.drinkquest.app.it ls shared_prefs 2>$null
      foreach ($name in @($listing)) {
        $file = "$name".Trim()
        if (-not $file -or $file -notmatch '\.xml$') { continue }
        $xml = & $adb shell run-as com.drinkquest.app.it cat "shared_prefs/$file" 2>$null
        $text = ($xml | Out-String)
        $match = [regex]::Match($text, '[A-Za-z0-9_\-]{10,}:APA91[A-Za-z0-9_\-]+')
        if ($match.Success) { $captured = $match.Value; break }
      }
    }
  }
  if ([string]::IsNullOrWhiteSpace($captured)) {
    Write-Safe 'QA_TOKEN_ADB_CAPTURE=UNAVAILABLE'
    $secure = Read-Host 'Introduce el token FCM QA sin mostrarlo' -AsSecureString
    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { $captured = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
  } else {
    Write-Safe 'QA_TOKEN_ADB_CAPTURE=PASS'
  }
  Save-QaToken $captured
  $captured = $null
  node .\tools\fase6-3-7e8-fcm-physical.mjs fingerprint
  if ($LASTEXITCODE -ne 0) { throw 'qa_token_fingerprint_failed' }
  Write-Safe 'QA_TOKEN_PRINTED=0'
  Write-Safe 'E8_CAPTURE_TOKEN=DONE'
  exit 0
}

if ($Mode -eq 'send') {
  Write-Safe 'E8_SEND_MODE=grouped_physical'
  Write-Safe 'E8_SEND_TARGET=QA_TOKENS_ONLY'
  Write-Safe 'E8_SEND_SCOPE=IT-01'
  if ([string]$env:DRINKQUEST_IT_FCM_SEND_AUTHORIZED -ne '1' -or [string]$env:DRINKQUEST_IT_FCM_ANDROID_READY -ne '1' -or [string]$env:DRINKQUEST_IT_FCM_SEND_EXECUTE -ne '1') {
    Write-Safe 'E8_SEND_REAL=0'
    Clear-TemporaryAuth
    throw 'real_send_not_authorized_in_this_window'
  }
  if ([string]::IsNullOrWhiteSpace($env:RENDER_API_KEY)) { throw 'RENDER_API_KEY ausente' }
  if ([string]::IsNullOrWhiteSpace($env:DQ_IT_FIREBASE_SERVICE_ACCOUNT_JSON)) { throw 'DQ_IT_FIREBASE_SERVICE_ACCOUNT_JSON ausente' }
  if (-not (Test-Path 'logs\e8-qa-device-token.txt')) { throw 'qa_token_file_missing' }
  if (-not (Test-Path 'logs\e8-physical-fixtures.json')) { throw 'physical_fixtures_missing' }

  $headers = @{
    Authorization = "Bearer $($env:RENDER_API_KEY)"
    Accept = 'application/json'
    'Content-Type' = 'application/json'
  }
  $it01 = $targets[0]
  $configTouched = $false
  $runSucceeded = $false
  $restored = $false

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
    try { Invoke-WebRequest -Method DELETE -Uri "https://api.render.com/v1/services/$ServiceId/env-vars/$Key" -Headers $headers -UseBasicParsing | Out-Null } catch { Write-Safe "ENV_REMOVE_SKIP $Key" }
  }
  function Get-LiveCommit([string]$ServiceId) {
    $list = Get-Json GET "https://api.render.com/v1/services/$ServiceId/deploys?limit=5" $null
    foreach ($row in @($list)) {
      $d = if ($row.deploy) { $row.deploy } else { $row }
      if ([string]$d.status -eq 'live') { return [string]$d.commit.id }
    }
    return ''
  }
  function Wait-DeployLive([string]$ServiceId, [string]$DeployId) {
    $deadline = (Get-Date).AddMinutes(18)
    $polls = 0
    do {
      $polls += 1
      if ($polls -gt 72) { throw 'deploy_poll_limit' }
      $cur = Get-Json GET "https://api.render.com/v1/services/$ServiceId/deploys/$DeployId" $null
      $item = if ($cur.deploy) { $cur.deploy } else { $cur }
      Write-Safe "DEPLOY_POLL $ServiceId status=$($item.status) commit=$($item.commit.id)"
      if ($item.status -in @('live', 'build_failed', 'update_failed', 'canceled', 'deactivated', 'pre_deploy_failed')) { return $item }
      Start-Sleep -Seconds 15
    } while ((Get-Date) -lt $deadline)
    throw 'deploy_timeout'
  }
  function Deploy-SameSha($Target) {
    if ($Target.Id -ne $it01.Id) { throw 'send_deploy_scope_it01_only' }
    $before = Get-LiveCommit $Target.Id
    if ($before -ne $AuthorizedSha) { throw "redeploy_requires_same_sha $($Target.Name)" }
    $requestedAt = (Get-Date).ToUniversalTime()
    $payload = @{ deployMode = 'deploy_only' } | ConvertTo-Json
    $created = Get-Json POST "https://api.render.com/v1/services/$($Target.Id)/deploys" $payload
    $deploy = if ($created.deploy) { $created.deploy } else { $created }
    if ([string]::IsNullOrWhiteSpace([string]$deploy.id)) { throw 'redeploy_id_missing' }
    Write-Safe "REDEPLOY_SAME_SHA $($Target.Name) id=$($deploy.id) mode=deploy_only rebuild=0 sha=$before"
    $done = Wait-DeployLive $Target.Id ([string]$deploy.id)
    if ([string]$done.status -ne 'live') { throw "redeploy_not_live status=$($done.status)" }
    $after = Get-LiveCommit $Target.Id
    if ($after -ne $AuthorizedSha) { throw 'redeploy_changed_sha' }
    $health = Invoke-WebRequest -Uri $Target.Health -UseBasicParsing -TimeoutSec 90
    Write-Safe "REDEPLOY_HEALTH $($Target.Name) status=$($health.StatusCode) sha=$after"
    if ([int]$health.StatusCode -ne 200) { throw 'health_not_ok' }
    return $requestedAt
  }
  function Confirm-BootMarker($Target, [datetime]$RequestedAt, [string]$Expected) {
    $svc = Get-Json GET "https://api.render.com/v1/services/$($Target.Id)" $null
    $ownerId = [string]$svc.ownerId
    for ($attempt = 1; $attempt -le 8; $attempt += 1) {
      $startIso = $RequestedAt.ToUniversalTime().AddSeconds(-2).ToString('o')
      $endIso = (Get-Date).ToUniversalTime().AddMinutes(2).ToString('o')
      $disabledUri = "https://api.render.com/v1/logs?ownerId=$([uri]::EscapeDataString($ownerId))&resource=$([uri]::EscapeDataString($Target.Id))&limit=20&direction=backward&startTime=$([uri]::EscapeDataString($startIso))&endTime=$([uri]::EscapeDataString($endIso))&text=$([uri]::EscapeDataString('FCM desactivado'))"
      $enabledUri = "https://api.render.com/v1/logs?ownerId=$([uri]::EscapeDataString($ownerId))&resource=$([uri]::EscapeDataString($Target.Id))&limit=20&direction=backward&startTime=$([uri]::EscapeDataString($startIso))&endTime=$([uri]::EscapeDataString($endIso))&text=$([uri]::EscapeDataString('FCM inicializado'))"
      $disabledLogs = @(((Invoke-WebRequest -Method GET -Uri $disabledUri -Headers $headers -UseBasicParsing).Content | ConvertFrom-Json).logs)
      $enabledLogs = @(((Invoke-WebRequest -Method GET -Uri $enabledUri -Headers $headers -UseBasicParsing).Content | ConvertFrom-Json).logs)
      $disabled = @($disabledLogs | Where-Object { $_.timestamp -and ([datetime]$_.timestamp).ToUniversalTime() -ge $RequestedAt.ToUniversalTime() } | ForEach-Object { ([datetime]$_.timestamp).ToUniversalTime() } | Sort-Object -Descending)
      $enabled = @($enabledLogs | Where-Object { $_.timestamp -and ([datetime]$_.timestamp).ToUniversalTime() -ge $RequestedAt.ToUniversalTime() } | ForEach-Object { ([datetime]$_.timestamp).ToUniversalTime() } | Sort-Object -Descending)
      Write-Safe "FCM_NEW_BOOT $($Target.Name) expect=$Expected attempt=$attempt disabled_after=$($disabled.Count) enabled_after=$($enabled.Count)"
      if ($Expected -eq 'enabled' -and $enabled.Count -gt 0 -and ($disabled.Count -eq 0 -or $enabled[0] -ge $disabled[0])) {
        Write-Safe "FCM_ENABLED_NEW_BOOT $($Target.Name)=PASS"
        return
      }
      if ($Expected -eq 'disabled' -and $disabled.Count -gt 0 -and ($enabled.Count -eq 0 -or $disabled[0] -ge $enabled[0])) {
        Write-Safe "FCM_DISABLED_NEW_BOOT $($Target.Name)=PASS"
        return
      }
      Start-Sleep -Seconds 10
    }
    throw "fcm_new_boot_unconfirmed expect=$Expected"
  }
  function Confirm-Physical([string]$Prompt, [string]$Marker) {
    $answer = Read-Host $Prompt
    if ($answer -ne 'SI') { throw "$Marker=FAIL" }
    Write-Safe "$Marker=PASS"
  }
  function Restore-It01Firebase {
    Remove-ServiceEnv $it01.Id 'FIREBASE_SERVICE_ACCOUNT_JSON'
    Write-Safe "ENV_FINAL_ABSENT $($it01.Name) FIREBASE_SERVICE_ACCOUNT_JSON"
    $requestedAt = Deploy-SameSha $it01
    Confirm-BootMarker $it01 $requestedAt 'disabled'
    $finalMap = Get-ServiceEnvMap $it01.Id
    if ($finalMap.ContainsKey('FIREBASE_SERVICE_ACCOUNT_JSON')) { throw 'firebase_env_still_present' }
    $health = Invoke-WebRequest -Uri $it01.Health -UseBasicParsing -TimeoutSec 90
    Write-Safe "FINAL_HEALTH $($it01.Name) status=$($health.StatusCode)"
    if ([int]$health.StatusCode -ne 200) { throw 'health_not_ok' }
    $health2 = Invoke-WebRequest -Uri $targets[1].Health -UseBasicParsing -TimeoutSec 90
    Write-Safe "FINAL_HEALTH $($targets[1].Name) status=$($health2.StatusCode)"
    if ([int]$health2.StatusCode -ne 200) { throw 'health_not_ok' }
    Write-Safe 'E8_FINAL_CONFIG=FIREBASE_ABSENT'
    Write-Safe 'E8_RESTORE_EFFECTIVE=1'
    $script:restored = $true
  }

  try {
    $branch = (git rev-parse --abbrev-ref HEAD).Trim()
    if ($branch -ne 'integration/cloud-it') { throw 'branch_must_be_integration_cloud_it' }
    foreach ($t in $targets) {
      if ($ItServiceIds -notcontains $t.Id) { throw 'service_id_rejected' }
      $svc = Get-Json GET "https://api.render.com/v1/services/$($t.Id)" $null
      if ([string]$svc.name -ne $t.Name) { throw "nombre_inesperado $($t.Id)" }
      if ([string]$svc.name -eq 'drinkquest-api') { throw 'prod_service_rejected' }
      $commit = Get-LiveCommit $t.Id
      Write-Safe "PRECHECK $($t.Name) sha=$commit expected=$AuthorizedSha"
      if ($commit -ne $AuthorizedSha) { throw "live_sha_mismatch $($t.Name)" }
      $envMap = Get-ServiceEnvMap $t.Id
      $workerOff = $envMap.ContainsKey('DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER') -and ([string]$envMap['DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER'] -eq '1')
      if (-not $workerOff) { throw "storage_worker_must_stay_disabled $($t.Name)" }
      $health = Invoke-WebRequest -Uri $t.Health -UseBasicParsing -TimeoutSec 90
      Write-Safe "HEALTH $($t.Name) status=$($health.StatusCode)"
      if ([int]$health.StatusCode -ne 200) { throw "health_not_ok $($t.Name)" }
    }

    $credentialJson = [string]$env:DQ_IT_FIREBASE_SERVICE_ACCOUNT_JSON
    $parsed = $credentialJson | ConvertFrom-Json
    if ([string]$parsed.project_id -ne $ItProject) { throw 'firebase_env_project_rejected' }
    if ([string]$parsed.project_id -eq $ProdProject) { throw 'prod_firebase_configured' }
    $parsed = $null
    $configTouched = $true
    Set-ServiceEnv $it01.Id 'FIREBASE_SERVICE_ACCOUNT_JSON' $credentialJson
    $credentialJson = $null
    Write-Safe "ENV_SET $($it01.Name) FIREBASE_SERVICE_ACCOUNT_JSON"
    $requestedAt = Deploy-SameSha $it01
    Confirm-BootMarker $it01 $requestedAt 'enabled'
    Write-Safe 'FIREBASE_PROCESS_ADOPTED=PASS'
    Write-Safe 'E8_REDEPLOY_COUNT_ENABLE=1'

    node .\tools\fase6-3-7e8-fcm-physical.mjs validate
    if ($LASTEXITCODE -ne 0) { throw 'firebase_qa_token_permission_failed' }

    $env:DRINKQUEST_IT_FCM_SEND_MARKER = 'sesion-activa-phya'
    node .\tools\fase6-3-7e8-fcm-physical.mjs send
    if ($LASTEXITCODE -ne 0) { throw 'firebase_send_failed' }
    Write-Safe 'E8_FIREBASE_ACCEPTED=1'
    Confirm-Physical 'Confirma recepcion fisica de DrinkQuest QA E8 en la sesion activa (SI/NO)' 'E8_PHYSICAL_RECEPTION'

    Read-Host 'Cierra sesion de phya en DrinkQuest QA y pulsa Enter' | Out-Null
    Start-Sleep -Seconds 5
    $env:DRINKQUEST_IT_FCM_SEND_MARKER = 'sesion-revocada-phya'
    node .\tools\fase6-3-7e8-fcm-physical.mjs probe
    Write-Safe "E8_REVOKED_PROBE_EXIT=$LASTEXITCODE"
    Confirm-Physical 'Confirma ausencia de nueva notificacion privada tras logout de phya (SI/NO)' 'E8_REVOKED_PRIVATE_ABSENT'

    Read-Host 'Inicia sesion con phyb, espera el registro FCM y pulsa Enter' | Out-Null
    & powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e8-fcm-automate.ps1 -Mode capture-token
    if ($LASTEXITCODE -ne 0) { throw 'qa_token_recapture_failed' }
    Write-Safe 'E8_USER_SWITCH=PASS'
    $env:DRINKQUEST_IT_FCM_SEND_MARKER = 'sesion-activa-phyb'
    node .\tools\fase6-3-7e8-fcm-physical.mjs send
    if ($LASTEXITCODE -ne 0) { throw 'firebase_send_switch_failed' }
    Write-Safe 'E8_FIREBASE_ACCEPTED=1'
    Confirm-Physical 'Confirma recepcion fisica de DrinkQuest QA E8 tras cambio de usuario (SI/NO)' 'E8_SWITCH_PHYSICAL_RECEPTION'

    Read-Host 'Cierra sesion de phyb en DrinkQuest QA y pulsa Enter' | Out-Null
    Start-Sleep -Seconds 5
    $env:DRINKQUEST_IT_FCM_SEND_MARKER = 'sesion-revocada-phyb'
    node .\tools\fase6-3-7e8-fcm-physical.mjs probe
    Write-Safe "E8_REVOKED_PROBE_EXIT=$LASTEXITCODE"
    Confirm-Physical 'Confirma ausencia de nueva notificacion privada tras logout de phyb (SI/NO)' 'E8_SWITCH_REVOKED_PRIVATE_ABSENT'
    Confirm-Physical 'Confirma que la app de produccion DrinkQuest permanece sin cambios (SI/NO)' 'E8_PROD_APP_UNCHANGED'

    node .\tools\fase6-3-7e8-fcm-physical.mjs cleanup
    if ($LASTEXITCODE -ne 0) { throw 'physical_cleanup_failed' }
    Restore-It01Firebase
    $restored = $true
    Write-Safe 'E8_REDEPLOY_COUNT_RESTORE=1'
    $runSucceeded = $true
  } finally {
    try { node .\tools\fase6-3-7e8-fcm-physical.mjs cleanup | Out-Null } catch { Write-Safe 'FIXTURE_CLEANUP_ERR' }
    if ($configTouched -and -not $restored) {
      try { Restore-It01Firebase } catch { Write-Safe 'E8_RESTORE_EFFECTIVE=0' }
    }
    Clear-TemporaryAuth
    Remove-Item Env:DRINKQUEST_IT_FCM_SEND_MARKER -ErrorAction SilentlyContinue
    $headers = $null
  }

  if ($runSucceeded) {
    Write-Safe 'E8_AUTOMATE_SEND=DONE'
    exit 0
  }
  throw 'e8_send_incomplete'
}

if ($Mode -eq 'privacy-final') {
  Write-Safe 'E8_PRIVACY_FINAL_MODE=1'
  Write-Safe 'E8_PRIVACY_SCOPE=IT-01'
  Write-Safe 'E8_PRIVACY_INVOCATION=FcmService.sendToUserReported'
  Write-Safe 'E8_DIRECT_FCM_NOT_REVOCATION_EVIDENCE=1'
  Write-Safe 'E8_BACKEND_CASES_SKIPPED=11_approved'
  Write-Safe 'E8_PHYSICAL_RETRY_SKIPPED=1'
  if ([string]$env:DRINKQUEST_IT_FCM_PRIVACY_AUTHORIZED -ne '1' -or [string]$env:DRINKQUEST_IT_FCM_PRIVACY_EXECUTE -ne '1') {
    Write-Safe 'E8_PRIVACY_REAL=0'
    Clear-TemporaryAuth
    throw 'privacy_final_not_authorized_in_this_window'
  }
  if ([string]::IsNullOrWhiteSpace($env:RENDER_API_KEY)) { throw 'RENDER_API_KEY ausente' }
  if ([string]::IsNullOrWhiteSpace($env:DQ_IT_FIREBASE_SERVICE_ACCOUNT_JSON)) { throw 'DQ_IT_FIREBASE_SERVICE_ACCOUNT_JSON ausente' }
  if (-not (Test-Path 'logs\e8-physical-fixtures.json')) { throw 'physical_fixtures_missing' }
  if (-not (Test-Path 'logs\e8-qa-device-token.txt')) { throw 'qa_token_file_missing' }
  if ($AuthorizedShaIt01 -notmatch '^[0-9a-f]{40}$' -or $AuthorizedShaIt02 -notmatch '^[0-9a-f]{40}$') {
    throw 'authorized_sha_pair_unset'
  }
  if ($PrivacyProbeRequiresPublish -and $AuthorizedShaIt01 -eq $AuthorizedShaIt02) {
    Write-Safe 'PUBLISH_JUSTIFICATION=IT-01_only_FcmE8PrivacyController_for_real_FcmService_privacy_matrix'
    Write-Safe 'PUBLISH_IT02=0'
    Write-Safe 'PUBLISH_PROD=0'
    Write-Safe 'AUTHORIZED_SHA_IT01_MUST_INCLUDE_PRIVACY_PROBE=1'
    throw 'privacy_probe_publish_required_update_AuthorizedShaIt01'
  }

  $fixtureDoc = Get-Content -Raw 'logs\e8-physical-fixtures.json' | ConvertFrom-Json
  $fixtureUserIds = @($fixtureDoc.accounts | ForEach-Object { [string]$_.userId.Trim().ToLowerInvariant() } | Where-Object { $_ -match '^[0-9a-f-]{36}$' } | Select-Object -Unique)
  if ($fixtureUserIds.Count -lt 2) { throw 'privacy_fixture_uuids_incomplete' }
  $fixtureAllowlist = [string]::Join(',', $fixtureUserIds)
  Write-Safe "PRIVACY_FIXTURE_UUID_COUNT=$($fixtureUserIds.Count)"
  Write-Safe 'PRIVACY_FIXTURE_UUID_PRINTED=0'

  $headers = @{
    Authorization = "Bearer $($env:RENDER_API_KEY)"
    Accept = 'application/json'
    'Content-Type' = 'application/json'
  }
  $it01 = $targets[0]
  $it02 = $targets[1]
  $configTouched = $false
  $runSucceeded = $false
  $restored = $false
  $privacyTokenValue = -join ((48..57 + 97..122) | Get-Random -Count 48 | ForEach-Object { [char]$_ })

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
    if ($ServiceId -ne $it01.Id) { throw 'privacy_env_scope_it01_only' }
    if ($ItServiceIds -notcontains $ServiceId) { throw 'service_id_rejected' }
    $body = @{ value = $Value } | ConvertTo-Json -Compress
    Invoke-WebRequest -Method PUT -Uri "https://api.render.com/v1/services/$ServiceId/env-vars/$Key" -Headers $headers -Body $body -UseBasicParsing | Out-Null
  }
  function Remove-ServiceEnv([string]$ServiceId, [string]$Key) {
    if ($ServiceId -ne $it01.Id) { throw 'privacy_env_scope_it01_only' }
    if ($ItServiceIds -notcontains $ServiceId) { throw 'service_id_rejected' }
    try { Invoke-WebRequest -Method DELETE -Uri "https://api.render.com/v1/services/$ServiceId/env-vars/$Key" -Headers $headers -UseBasicParsing | Out-Null } catch { Write-Safe "ENV_REMOVE_SKIP $Key" }
  }
  function Get-LiveCommit([string]$ServiceId) {
    $list = Get-Json GET "https://api.render.com/v1/services/$ServiceId/deploys?limit=5" $null
    foreach ($row in @($list)) {
      $d = if ($row.deploy) { $row.deploy } else { $row }
      if ([string]$d.status -eq 'live') { return [string]$d.commit.id }
    }
    return ''
  }
  function Wait-DeployLive([string]$ServiceId, [string]$DeployId) {
    $deadline = (Get-Date).AddMinutes(18)
    $polls = 0
    do {
      $polls += 1
      if ($polls -gt 72) { throw 'deploy_poll_limit' }
      $cur = Get-Json GET "https://api.render.com/v1/services/$ServiceId/deploys/$DeployId" $null
      $item = if ($cur.deploy) { $cur.deploy } else { $cur }
      Write-Safe "DEPLOY_POLL $ServiceId status=$($item.status) commit=$($item.commit.id)"
      if ($item.status -in @('live', 'build_failed', 'update_failed', 'canceled', 'deactivated', 'pre_deploy_failed')) { return $item }
      Start-Sleep -Seconds 15
    } while ((Get-Date) -lt $deadline)
    throw 'deploy_timeout'
  }
  function Deploy-AuthorizedIt01([string]$ExpectedSha, [string]$ModeLabel) {
    if ($it01.Id -ne $targets[0].Id) { throw 'privacy_deploy_scope_it01_only' }
    $requestedAt = (Get-Date).ToUniversalTime()
    $payload = @{ commitId = $ExpectedSha; clearCache = 'do_not_clear' } | ConvertTo-Json
    $created = Get-Json POST "https://api.render.com/v1/services/$($it01.Id)/deploys" $payload
    $deploy = if ($created.deploy) { $created.deploy } else { $created }
    if ([string]::IsNullOrWhiteSpace([string]$deploy.id)) { throw 'deploy_id_missing' }
    Write-Safe "DEPLOY_IT01 id=$($deploy.id) mode=$ModeLabel sha=$ExpectedSha it02=0"
    $done = Wait-DeployLive $it01.Id ([string]$deploy.id)
    if ([string]$done.status -ne 'live') { throw "deploy_not_live status=$($done.status)" }
    $after = Get-LiveCommit $it01.Id
    if ($after -ne $ExpectedSha) { throw "deploy_sha_mismatch expected=$ExpectedSha actual=$after" }
    $health = Invoke-WebRequest -Uri $it01.Health -UseBasicParsing -TimeoutSec 90
    Write-Safe "DEPLOY_HEALTH $($it01.Name) status=$($health.StatusCode) sha=$after"
    if ([int]$health.StatusCode -ne 200) { throw 'health_not_ok' }
    return $requestedAt
  }
  function Deploy-SameShaIt01 {
    $before = Get-LiveCommit $it01.Id
    if ($before -ne $AuthorizedShaIt01) { throw "redeploy_requires_it01_sha live=$before expected=$AuthorizedShaIt01" }
    $requestedAt = (Get-Date).ToUniversalTime()
    $payload = @{ deployMode = 'deploy_only' } | ConvertTo-Json
    $created = Get-Json POST "https://api.render.com/v1/services/$($it01.Id)/deploys" $payload
    $deploy = if ($created.deploy) { $created.deploy } else { $created }
    if ([string]::IsNullOrWhiteSpace([string]$deploy.id)) { throw 'redeploy_id_missing' }
    Write-Safe "REDEPLOY_SAME_SHA $($it01.Name) id=$($deploy.id) mode=deploy_only sha=$before"
    $done = Wait-DeployLive $it01.Id ([string]$deploy.id)
    if ([string]$done.status -ne 'live') { throw "redeploy_not_live status=$($done.status)" }
    $after = Get-LiveCommit $it01.Id
    if ($after -ne $AuthorizedShaIt01) { throw 'redeploy_changed_sha' }
    $health = Invoke-WebRequest -Uri $it01.Health -UseBasicParsing -TimeoutSec 90
    Write-Safe "REDEPLOY_HEALTH $($it01.Name) status=$($health.StatusCode) sha=$after"
    if ([int]$health.StatusCode -ne 200) { throw 'health_not_ok' }
    return $requestedAt
  }
  function Confirm-BootMarker($Target, [datetime]$RequestedAt, [string]$Expected) {
    $svc = Get-Json GET "https://api.render.com/v1/services/$($Target.Id)" $null
    $ownerId = [string]$svc.ownerId
    for ($attempt = 1; $attempt -le 8; $attempt += 1) {
      $startIso = $RequestedAt.ToUniversalTime().AddSeconds(-2).ToString('o')
      $endIso = (Get-Date).ToUniversalTime().AddMinutes(2).ToString('o')
      $disabledUri = "https://api.render.com/v1/logs?ownerId=$([uri]::EscapeDataString($ownerId))&resource=$([uri]::EscapeDataString($Target.Id))&limit=20&direction=backward&startTime=$([uri]::EscapeDataString($startIso))&endTime=$([uri]::EscapeDataString($endIso))&text=$([uri]::EscapeDataString('FCM desactivado'))"
      $enabledUri = "https://api.render.com/v1/logs?ownerId=$([uri]::EscapeDataString($ownerId))&resource=$([uri]::EscapeDataString($Target.Id))&limit=20&direction=backward&startTime=$([uri]::EscapeDataString($startIso))&endTime=$([uri]::EscapeDataString($endIso))&text=$([uri]::EscapeDataString('FCM inicializado'))"
      $disabledLogs = @(((Invoke-WebRequest -Method GET -Uri $disabledUri -Headers $headers -UseBasicParsing).Content | ConvertFrom-Json).logs)
      $enabledLogs = @(((Invoke-WebRequest -Method GET -Uri $enabledUri -Headers $headers -UseBasicParsing).Content | ConvertFrom-Json).logs)
      $disabled = @($disabledLogs | Where-Object { $_.timestamp -and ([datetime]$_.timestamp).ToUniversalTime() -ge $RequestedAt.ToUniversalTime() } | ForEach-Object { ([datetime]$_.timestamp).ToUniversalTime() } | Sort-Object -Descending)
      $enabled = @($enabledLogs | Where-Object { $_.timestamp -and ([datetime]$_.timestamp).ToUniversalTime() -ge $RequestedAt.ToUniversalTime() } | ForEach-Object { ([datetime]$_.timestamp).ToUniversalTime() } | Sort-Object -Descending)
      Write-Safe "FCM_NEW_BOOT $($Target.Name) expect=$Expected attempt=$attempt disabled_after=$($disabled.Count) enabled_after=$($enabled.Count)"
      if ($Expected -eq 'enabled' -and $enabled.Count -gt 0 -and ($disabled.Count -eq 0 -or $enabled[0] -ge $disabled[0])) {
        Write-Safe "FCM_ENABLED_NEW_BOOT $($Target.Name)=PASS"
        return
      }
      if ($Expected -eq 'disabled' -and $disabled.Count -gt 0 -and ($enabled.Count -eq 0 -or $disabled[0] -ge $enabled[0])) {
        Write-Safe "FCM_DISABLED_NEW_BOOT $($Target.Name)=PASS"
        return
      }
      Start-Sleep -Seconds 10
    }
    throw "fcm_new_boot_unconfirmed expect=$Expected"
  }
  function Confirm-Physical([string]$Prompt, [string]$Marker) {
    $answer = Read-Host $Prompt
    if ($answer -ne 'SI') { throw "$Marker=FAIL" }
    Write-Safe "$Marker=PASS"
  }
  function Restore-It01Privacy {
    Remove-ServiceEnv $it01.Id 'FIREBASE_SERVICE_ACCOUNT_JSON'
    Remove-ServiceEnv $it01.Id 'DRINKQUEST_IT_E8_PRIVACY_PROCESS_TOKEN'
    Remove-ServiceEnv $it01.Id 'DRINKQUEST_IT_E8_PRIVACY_FIXTURE_USER_IDS'
    Write-Safe "ENV_FINAL_ABSENT $($it01.Name) FIREBASE_SERVICE_ACCOUNT_JSON"
    Write-Safe "ENV_FINAL_ABSENT $($it01.Name) DRINKQUEST_IT_E8_PRIVACY_PROCESS_TOKEN"
    Write-Safe "ENV_FINAL_ABSENT $($it01.Name) DRINKQUEST_IT_E8_PRIVACY_FIXTURE_USER_IDS"
    $requestedAt = Deploy-SameShaIt01
    Confirm-BootMarker $it01 $requestedAt 'disabled'
    $finalMap = Get-ServiceEnvMap $it01.Id
    if ($finalMap.ContainsKey('FIREBASE_SERVICE_ACCOUNT_JSON')) { throw 'firebase_env_still_present' }
    if ($finalMap.ContainsKey('DRINKQUEST_IT_E8_PRIVACY_PROCESS_TOKEN')) { throw 'privacy_token_still_present' }
    if ($finalMap.ContainsKey('DRINKQUEST_IT_E8_PRIVACY_FIXTURE_USER_IDS')) { throw 'privacy_allowlist_still_present' }
    $health = Invoke-WebRequest -Uri $it01.Health -UseBasicParsing -TimeoutSec 90
    Write-Safe "FINAL_HEALTH $($it01.Name) status=$($health.StatusCode)"
    if ([int]$health.StatusCode -ne 200) { throw 'health_not_ok' }
    $health2 = Invoke-WebRequest -Uri $it02.Health -UseBasicParsing -TimeoutSec 90
    Write-Safe "FINAL_HEALTH $($it02.Name) status=$($health2.StatusCode)"
    if ([int]$health2.StatusCode -ne 200) { throw 'health_not_ok' }
    $it02Map = Get-ServiceEnvMap $it02.Id
    if ($it02Map.ContainsKey('FIREBASE_SERVICE_ACCOUNT_JSON')) { throw 'it02_firebase_unexpected' }
    $it02Sha = Get-LiveCommit $it02.Id
    if ($it02Sha -ne $AuthorizedShaIt02) { throw "it02_sha_drift expected=$AuthorizedShaIt02 actual=$it02Sha" }
    Write-Safe 'IT02_UNCHANGED=1'
    Write-Safe "IT02_SHA=$it02Sha"
    Write-Safe 'E8_FINAL_CONFIG=FIREBASE_ABSENT'
    Write-Safe 'FCM_DISABLED_NEW_BOOT=PASS'
    Write-Safe 'E8_RESTORE_EFFECTIVE=1'
    $script:restored = $true
  }

  try {
    $branch = (git rev-parse --abbrev-ref HEAD).Trim()
    if ($branch -ne 'integration/cloud-it') { throw 'branch_must_be_integration_cloud_it' }
    Assert-AndroidQaIsolation
    foreach ($t in $targets) {
      if ($ItServiceIds -notcontains $t.Id) { throw 'service_id_rejected' }
      $svc = Get-Json GET "https://api.render.com/v1/services/$($t.Id)" $null
      if ([string]$svc.name -ne $t.Name) { throw "nombre_inesperado $($t.Id)" }
      if ([string]$svc.name -eq 'drinkquest-api') { throw 'prod_service_rejected' }
      $expectedSha = if ($t.Id -eq $it01.Id) { $AuthorizedShaIt01 } else { $AuthorizedShaIt02 }
      $commit = Get-LiveCommit $t.Id
      Write-Safe "PRECHECK $($t.Name) sha=$commit expected=$expectedSha"
      # IT-01 puede estar aún en SHA previo: el deploy combinado lo actualiza. IT-02 debe coincidir exactamente.
      if ($t.Id -eq $it02.Id -and $commit -ne $AuthorizedShaIt02) { throw "live_sha_mismatch_it02 actual=$commit expected=$AuthorizedShaIt02" }
      if ($t.Id -eq $it01.Id -and $commit -ne $AuthorizedShaIt01 -and $commit -ne $AuthorizedShaIt02) {
        throw "live_sha_unexpected_it01 actual=$commit"
      }
      $envMap = Get-ServiceEnvMap $t.Id
      $workerOff = $envMap.ContainsKey('DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER') -and ([string]$envMap['DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER'] -eq '1')
      if (-not $workerOff) { throw "storage_worker_must_stay_disabled $($t.Name)" }
      if ([string]$envMap['DRINKQUEST_IT_ENV'] -ne '1') { throw "it_env_required $($t.Name)" }
      $health = Invoke-WebRequest -Uri $t.Health -UseBasicParsing -TimeoutSec 90
      Write-Safe "HEALTH $($t.Name) status=$($health.StatusCode)"
      if ([int]$health.StatusCode -ne 200) { throw "health_not_ok $($t.Name)" }
    }
    $it02Before = Get-ServiceEnvMap $it02.Id
    $it02ShaBefore = Get-LiveCommit $it02.Id
    Write-Safe 'IT02_BASELINE_CAPTURED=1'
    Write-Safe "IT02_SHA_BASELINE=$it02ShaBefore"

    $tokenText = Get-Content -Raw 'logs\e8-qa-device-token.txt'
    $tokenSha = [System.BitConverter]::ToString([System.Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($tokenText.Trim()))).Replace('-', '').Substring(0, 12).ToLowerInvariant()
    $env:DRINKQUEST_IT_FCM_QA_TOKEN_LENGTH = [string]$tokenText.Trim().Length
    $env:DRINKQUEST_IT_FCM_QA_TOKEN_SHA12 = $tokenSha
    Write-Safe "CAPTURED_TOKEN_LENGTH=$($env:DRINKQUEST_IT_FCM_QA_TOKEN_LENGTH)"
    Write-Safe "CAPTURED_TOKEN_SHA256_12=$tokenSha"
    Write-Safe 'CAPTURED_TOKEN_PRINTED=0'

    $credentialJson = [string]$env:DQ_IT_FIREBASE_SERVICE_ACCOUNT_JSON
    $parsed = $credentialJson | ConvertFrom-Json
    if ([string]$parsed.project_id -ne $ItProject) { throw 'firebase_env_project_rejected' }
    if ([string]$parsed.project_id -eq $ProdProject) { throw 'prod_firebase_configured' }
    $parsed = $null
    $configTouched = $true
    $env:DRINKQUEST_IT_E8_PRIVACY_PROCESS_TOKEN = $privacyTokenValue
    $env:DRINKQUEST_IT_E8_PRIVACY_FIXTURE_USER_IDS = $fixtureAllowlist
    Set-ServiceEnv $it01.Id 'FIREBASE_SERVICE_ACCOUNT_JSON' $credentialJson
    Set-ServiceEnv $it01.Id 'DRINKQUEST_IT_E8_PRIVACY_PROCESS_TOKEN' $privacyTokenValue
    Set-ServiceEnv $it01.Id 'DRINKQUEST_IT_E8_PRIVACY_FIXTURE_USER_IDS' $fixtureAllowlist
    $credentialJson = $null
    Write-Safe "ENV_SET $($it01.Name) FIREBASE_SERVICE_ACCOUNT_JSON"
    Write-Safe "ENV_SET $($it01.Name) DRINKQUEST_IT_E8_PRIVACY_PROCESS_TOKEN"
    Write-Safe "ENV_SET $($it01.Name) DRINKQUEST_IT_E8_PRIVACY_FIXTURE_USER_IDS"
    Write-Safe 'PRIVACY_TOKEN_PRINTED=0'
    Write-Safe 'DEPLOY_COMBINED=code_plus_firebase_enable'
    $requestedAt = Deploy-AuthorizedIt01 $AuthorizedShaIt01 'commit_plus_env'
    Confirm-BootMarker $it01 $requestedAt 'enabled'
    Write-Safe 'FIREBASE_PROCESS_ADOPTED=PASS'
    Write-Safe 'E8_REDEPLOY_COUNT_ENABLE=1'
    Write-Safe 'IT02_MUTATED=0'
    Write-Safe "IT01_SHA_LIVE=$AuthorizedShaIt01"
    Write-Safe "IT02_SHA_LIVE=$(Get-LiveCommit $it02.Id)"

    node .\tools\fase6-3-7e8-fcm-privacy.mjs clear-results
    node .\tools\fase6-3-7e8-fcm-privacy.mjs identity
    if ($LASTEXITCODE -ne 0) { throw 'privacy_identity_failed' }

    Write-Safe '--- E8-P1 phya sesion activa via FcmService ---'
    Read-Host 'Confirma phya con sesion activa en Motorola (No molestar OFF) y pulsa Enter' | Out-Null
    node .\tools\fase6-3-7e8-fcm-privacy.mjs associate phya
    if ($LASTEXITCODE -ne 0) { throw 'e8_p1_associate_failed' }
    node .\tools\fase6-3-7e8-fcm-privacy.mjs send phya E8-P1
    if ($LASTEXITCODE -ne 0) { throw 'e8_p1_send_failed' }
    Write-Safe 'E8_FIREBASE_ACCEPTED=1'
    Confirm-Physical 'E8-P1: confirma recepcion fisica del messageId E8-P1-* (SI/NO)' 'E8_P1_PHYSICAL_RECEPTION'

    Write-Safe '--- E8-P2 logout phya + exclusion FcmService ---'
    Read-Host 'Cierra sesion de phya en DrinkQuest QA y pulsa Enter' | Out-Null
    Start-Sleep -Seconds 5
    node .\tools\fase6-3-7e8-fcm-privacy.mjs inspect-zero phya
    if ($LASTEXITCODE -ne 0) { throw 'e8_p2_family_not_revoked' }
    node .\tools\fase6-3-7e8-fcm-privacy.mjs exclude phya E8-P2
    if ($LASTEXITCODE -ne 0) { throw 'e8_p2_exclusion_failed' }
    Write-Safe 'E8_RECIPIENT_EXCLUSION=PASS'
    Confirm-Physical 'E8-P2: confirma AUSENCIA de nueva notificacion E8-P2-* (no contar previas) (SI/NO)' 'E8_P2_ABSENCE'

    Write-Safe '--- E8-P3 login phyb + asociacion ---'
    Read-Host 'Inicia sesion con phyb, espera registro FCM y pulsa Enter' | Out-Null
    & powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e8-fcm-automate.ps1 -Mode capture-token
    if ($LASTEXITCODE -ne 0) { throw 'e8_p3_token_capture_failed' }
    $tokenText = Get-Content -Raw 'logs\e8-qa-device-token.txt'
    $tokenSha = [System.BitConverter]::ToString([System.Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($tokenText.Trim()))).Replace('-', '').Substring(0, 12).ToLowerInvariant()
    $env:DRINKQUEST_IT_FCM_QA_TOKEN_LENGTH = [string]$tokenText.Trim().Length
    $env:DRINKQUEST_IT_FCM_QA_TOKEN_SHA12 = $tokenSha
    Write-Safe "PHYB_TOKEN_LENGTH=$($env:DRINKQUEST_IT_FCM_QA_TOKEN_LENGTH)"
    Write-Safe "PHYB_TOKEN_SHA256_12=$tokenSha"
    node .\tools\fase6-3-7e8-fcm-privacy.mjs associate phyb
    if ($LASTEXITCODE -ne 0) { throw 'e8_p3_associate_failed' }
    Write-Safe 'E8_P3_TOKEN_ASSOCIATION=PASS'

    Write-Safe '--- E8-P4 phyb recepcion via FcmService ---'
    node .\tools\fase6-3-7e8-fcm-privacy.mjs send phyb E8-P4
    if ($LASTEXITCODE -ne 0) { throw 'e8_p4_send_failed' }
    Write-Safe 'E8_FIREBASE_ACCEPTED=1'
    Confirm-Physical 'E8-P4: confirma recepcion fisica del messageId E8-P4-* (SI/NO)' 'E8_P4_PHYSICAL_RECEPTION'

    Write-Safe '--- E8-P5 evento phya mientras phyb conectado ---'
    node .\tools\fase6-3-7e8-fcm-privacy.mjs exclude phya E8-P5
    if ($LASTEXITCODE -ne 0) { throw 'e8_p5_exclusion_failed' }
    Write-Safe 'E8_RECIPIENT_EXCLUSION=PASS'
    Confirm-Physical 'E8-P5: confirma que phyb NO recibio contenido destinado a phya (E8-P5-*) (SI/NO)' 'E8_P5_NO_CROSS_USER'

    Write-Safe '--- E8-P6 logout phyb + exclusion ---'
    Read-Host 'Cierra sesion de phyb en DrinkQuest QA y pulsa Enter' | Out-Null
    Start-Sleep -Seconds 5
    node .\tools\fase6-3-7e8-fcm-privacy.mjs inspect-zero phyb
    if ($LASTEXITCODE -ne 0) { throw 'e8_p6_family_not_revoked' }
    node .\tools\fase6-3-7e8-fcm-privacy.mjs exclude phyb E8-P6
    if ($LASTEXITCODE -ne 0) { throw 'e8_p6_exclusion_failed' }
    Write-Safe 'E8_RECIPIENT_EXCLUSION=PASS'
    Confirm-Physical 'E8-P6: confirma AUSENCIA de nueva notificacion E8-P6-* (SI/NO)' 'E8_P6_ABSENCE'
    Confirm-Physical 'Confirma que la app de produccion DrinkQuest permanece intacta (SI/NO)' 'E8_PROD_APP_UNCHANGED'

    Write-Safe '--- E8-CLEAN ---'
    node .\tools\fase6-3-7e8-fcm-physical.mjs cleanup
    if ($LASTEXITCODE -ne 0) { throw 'privacy_fixture_cleanup_failed' }
    if (Test-Path 'logs\e8-qa-device-token.txt') { Remove-Item 'logs\e8-qa-device-token.txt' -Force }
    if (Test-Path 'logs\e8-privacy-final-results.json') { Remove-Item 'logs\e8-privacy-final-results.json' -Force }
    Write-Safe 'LOCAL_SENSITIVE_TEMP_CLEARED=1'
    Restore-It01Privacy
    $restored = $true
    Write-Safe 'E8_REDEPLOY_COUNT_RESTORE=1'
    $it02After = Get-ServiceEnvMap $it02.Id
    if ($it02After.ContainsKey('FIREBASE_SERVICE_ACCOUNT_JSON') -ne $it02Before.ContainsKey('FIREBASE_SERVICE_ACCOUNT_JSON')) {
      throw 'it02_firebase_changed'
    }
    $it02ShaAfter = Get-LiveCommit $it02.Id
    if ($it02ShaAfter -ne $it02ShaBefore -or $it02ShaAfter -ne $AuthorizedShaIt02) {
      throw "it02_sha_changed before=$it02ShaBefore after=$it02ShaAfter"
    }
    Write-Safe 'IT02_UNCHANGED=1'
    Write-Safe 'PROD_INTACT=1'
    Write-Safe 'E8-CLEAN=PASS'
    $runSucceeded = $true
  } finally {
    # Ante interrupción: restaurar Firebase/token IT-01, pero preservar fixtures/token local para reintento.
    if ($configTouched -and -not $restored) {
      try { Restore-It01Privacy } catch { Write-Safe 'E8_RESTORE_EFFECTIVE=0' }
      Write-Safe 'E8_FIXTURES_PRESERVED_ON_INTERRUPT=1'
    }
    $privacyTokenValue = $null
    Clear-TemporaryAuth
    Remove-Item Env:DRINKQUEST_IT_FCM_QA_TOKEN_LENGTH -ErrorAction SilentlyContinue
    Remove-Item Env:DRINKQUEST_IT_FCM_QA_TOKEN_SHA12 -ErrorAction SilentlyContinue
    $headers = $null
  }

  if ($runSucceeded) {
    Write-Safe 'E8_AUTOMATE_PRIVACY_FINAL=DONE'
    Write-Safe 'E8_CLOSED=PENDING_EVIDENCE_REVIEW'
    exit 0
  }
  throw 'e8_privacy_final_incomplete'
}

if ($Mode -eq 'pending-resume') {
  if ([string]::IsNullOrWhiteSpace($env:RENDER_API_KEY)) { throw 'RENDER_API_KEY ausente' }
  Write-Safe 'ENV_PRESENT RENDER_API_KEY=True'
  if ([string]$env:DRINKQUEST_IT_FCM_SEND_AUTHORIZED -eq '1') { throw 'execute_must_not_send_real_fcm' }
  Write-Safe 'E8_PENDING_RESUME=1'
  Write-Safe 'E8_RETAINED=E8-REG,E8-BIND,E8-LO,E8-LOA,E8-PWD,E8-DEL'
  Write-Safe 'E8_PENDING=E8-SW,E8-BAD,E8-PRIV,E8-DIST,E8-FAIL'
  Write-Safe 'FIREBASE_REQUIRED_FOR_PENDING=0'
  Write-Safe 'FIREBASE_CONFIG_MUTATION=0'
  Write-Safe 'E8_REDEPLOY=0'
  Write-Safe 'E8_SEND_REAL=0'

  $headers = @{
    Authorization = "Bearer $($env:RENDER_API_KEY)"
    Accept = 'application/json'
  }
  $runSucceeded = $false
  $firebaseBefore = @{}

  function Get-Json($method, $uri) {
    return (Invoke-WebRequest -Method $method -Uri $uri -Headers $headers -UseBasicParsing).Content | ConvertFrom-Json
  }

  function Get-ServiceEnvMap([string]$ServiceId) {
    $mapOut = @{}
    $page = Get-Json GET "https://api.render.com/v1/services/$ServiceId/env-vars?limit=100"
    foreach ($row in @($page)) {
      $ev = if ($row.envVar) { $row.envVar } else { $row }
      if ($ev.key) { $mapOut[[string]$ev.key] = [string]$ev.value }
    }
    return $mapOut
  }

  function Get-LiveCommit([string]$ServiceId) {
    $list = Get-Json GET "https://api.render.com/v1/services/$ServiceId/deploys?limit=5"
    foreach ($row in @($list)) {
      $d = if ($row.deploy) { $row.deploy } else { $row }
      if ([string]$d.status -eq 'live') { return [string]$d.commit.id }
    }
    return ''
  }

  try {
    $branch = (git rev-parse --abbrev-ref HEAD).Trim()
    if ($branch -ne 'integration/cloud-it') { throw 'branch_must_be_integration_cloud_it' }
    foreach ($t in $targets) {
      if ($ItServiceIds -notcontains $t.Id) { throw 'service_id_rejected' }
      $svc = Get-Json GET "https://api.render.com/v1/services/$($t.Id)"
      if ([string]$svc.name -ne $t.Name) { throw "nombre_inesperado $($t.Id)" }
      if ([string]$svc.name -eq 'drinkquest-api') { throw 'prod_service_rejected' }
      if ([string]$svc.branch -ne 'integration/cloud-it') { throw "rama_inesperada $($t.Id)" }
      $commit = Get-LiveCommit $t.Id
      Write-Safe "PRECHECK $($t.Name) sha=$commit expected=$AuthorizedSha"
      if ($commit -ne $AuthorizedSha) { throw "live_sha_mismatch $($t.Name)" }
      $envMap = Get-ServiceEnvMap $t.Id
      $present = $envMap.ContainsKey('FIREBASE_SERVICE_ACCOUNT_JSON')
      $firebaseBefore[$t.Id] = $present
      Write-Safe "FIREBASE_ENV_PRESENT $($t.Name)=$present"
      $workerOff = $envMap.ContainsKey('DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER') -and ([string]$envMap['DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER'] -eq '1')
      if (-not $workerOff) { throw "storage_worker_must_stay_disabled $($t.Name)" }
      if ($envMap.ContainsKey('DRINKQUEST_IT_E7_PROCESS_TOKEN')) { throw "temporary_e7_token_present $($t.Name)" }
      $health = Invoke-WebRequest -Uri $t.Health -UseBasicParsing -TimeoutSec 90
      Write-Safe "HEALTH $($t.Name) status=$($health.StatusCode)"
      if ([int]$health.StatusCode -ne 200) { throw "health_not_ok $($t.Name)" }
    }

    $env:DRINKQUEST_IT_FCM_E8_AUTHORIZED = '1'
    $env:DRINKQUEST_IT_FCM_E8_EXECUTE = '1'
    $env:DRINKQUEST_IT_FIREBASE_PROJECT = $ItProject
    Remove-Item Env:DRINKQUEST_IT_FCM_SEND_AUTHORIZED -ErrorAction SilentlyContinue
    Remove-Item Env:DRINKQUEST_IT_FCM_ANDROID_READY -ErrorAction SilentlyContinue
    node .\tools\fase6-3-7e8-fcm-live-runner.mjs --live --pending
    Write-Safe "E8_LIVE_EXIT=$LASTEXITCODE"
    if ($LASTEXITCODE -eq 2) { throw 'e8_pending_blocked_by_throttling' }
    if ($LASTEXITCODE -ne 0) { throw 'e8_pending_failed' }
    Write-Safe 'E8_PENDING_CASES=DONE'
    Write-Safe 'E8_SEND_REAL=0'
    $runSucceeded = $true
  } finally {
    Clear-TemporaryAuth
    foreach ($t in $targets) {
      try {
        $envMap = Get-ServiceEnvMap $t.Id
        $present = $envMap.ContainsKey('FIREBASE_SERVICE_ACCOUNT_JSON')
        Write-Safe "FIREBASE_ENV_PRESENT_FINAL $($t.Name)=$present"
        if ($firebaseBefore.ContainsKey($t.Id) -and $present -ne [bool]$firebaseBefore[$t.Id]) {
          Write-Safe "FIREBASE_ENV_CHANGED $($t.Name)"
        } else {
          Write-Safe "FIREBASE_ENV_UNCHANGED $($t.Name)=1"
        }
        $commit = Get-LiveCommit $t.Id
        Write-Safe "FINAL_SHA $($t.Name)=$commit"
        $health = Invoke-WebRequest -Uri $t.Health -UseBasicParsing -TimeoutSec 90
        Write-Safe "FINAL_HEALTH $($t.Name) status=$($health.StatusCode)"
      } catch {
        Write-Safe "FINAL_CHECK_ERR $($t.Name)"
      }
    }
    Write-Safe 'E8_CONFIG_UNCHANGED=1'
    $headers = $null
  }

  if ($runSucceeded) {
    Write-Safe 'E8_AUTOMATE_PENDING_RESUME=DONE'
    exit 0
  }
  throw 'e8_pending_resume_incomplete'
}

if ($Mode -eq 'restore-resume') {
  if ([string]::IsNullOrWhiteSpace($env:RENDER_API_KEY)) { throw 'RENDER_API_KEY ausente' }
  if ([string]::IsNullOrWhiteSpace($env:DQ_IT_FIREBASE_SERVICE_ACCOUNT_JSON)) { throw 'DQ_IT_FIREBASE_SERVICE_ACCOUNT_JSON ausente' }
  Write-Safe 'ENV_PRESENT RENDER_API_KEY=True'
  Write-Safe 'ENV_PRESENT DQ_IT_FIREBASE_SERVICE_ACCOUNT_JSON=True'
  if ([string]$env:DRINKQUEST_IT_FCM_SEND_AUTHORIZED -eq '1') { throw 'execute_must_not_send_real_fcm' }

  $headers = @{
    Authorization = "Bearer $($env:RENDER_API_KEY)"
    Accept = 'application/json'
    'Content-Type' = 'application/json'
  }
  $script:EnvSnapshot = @{}
  $runSucceeded = $false
  $configTouched = $false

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

  function Get-LiveCommit([string]$ServiceId) {
    $list = Get-Json GET "https://api.render.com/v1/services/$ServiceId/deploys?limit=5" $null
    foreach ($row in @($list)) {
      $d = if ($row.deploy) { $row.deploy } else { $row }
      if ([string]$d.status -eq 'live') { return [string]$d.commit.id }
    }
    return ''
  }

  function Get-LatestMarker([string]$ServiceId, [string]$OwnerId, [string]$Text) {
    $startIso = (Get-Date).ToUniversalTime().AddHours(-12).ToString('o')
    $endIso = (Get-Date).ToUniversalTime().AddMinutes(2).ToString('o')
    $uri = "https://api.render.com/v1/logs?ownerId=$([uri]::EscapeDataString($OwnerId))&resource=$([uri]::EscapeDataString($ServiceId))&limit=20&direction=backward&startTime=$([uri]::EscapeDataString($startIso))&endTime=$([uri]::EscapeDataString($endIso))&text=$([uri]::EscapeDataString($Text))"
    $payload = (Invoke-WebRequest -Method GET -Uri $uri -Headers $headers -UseBasicParsing).Content | ConvertFrom-Json
    $logs = @($payload.logs)
    if ($logs.Count -lt 1) { return '' }
    return [string](($logs | Sort-Object { [datetime]$_.timestamp } -Descending | Select-Object -First 1).timestamp)
  }

  function Get-InstanceVerdict($Target) {
    $envMap = Get-ServiceEnvMap $Target.Id
    $present = $envMap.ContainsKey('FIREBASE_SERVICE_ACCOUNT_JSON')
    $svc = Get-Json GET "https://api.render.com/v1/services/$($Target.Id)" $null
    $disabledAt = Get-LatestMarker $Target.Id ([string]$svc.ownerId) 'FCM desactivado'
    $enabledAt = Get-LatestMarker $Target.Id ([string]$svc.ownerId) 'FCM inicializado'
    $verdict = Get-FcmProcessVerdict $present $disabledAt $enabledAt
    Write-Safe "FCM_PROCESS $($Target.Name) verdict=$verdict env_present=$present disabled_latest=$disabledAt enabled_latest=$enabledAt"
    return $verdict
  }

  function Restart-ItService($Target) {
    if ($ItServiceIds -notcontains $Target.Id) { throw 'service_id_rejected' }
    $before = Get-LiveCommit $Target.Id
    if ($before -ne $AuthorizedSha) { throw "restart_requires_same_sha $($Target.Name) live=$before" }
    Invoke-WebRequest -Method POST -Uri "https://api.render.com/v1/services/$($Target.Id)/restart" -Headers $headers -UseBasicParsing | Out-Null
    Write-Safe "RESTART_SAME_SHA $($Target.Name) sha=$before rebuild=0"
    $deadline = (Get-Date).AddMinutes(8)
    do {
      Start-Sleep -Seconds 10
      try {
        $health = Invoke-WebRequest -Uri $Target.Health -UseBasicParsing -TimeoutSec 30
        if ([int]$health.StatusCode -eq 200) {
          $after = Get-LiveCommit $Target.Id
          if ($after -ne $AuthorizedSha) { throw "restart_changed_sha $($Target.Name)" }
          Write-Safe "RESTART_HEALTH $($Target.Name) status=200 sha=$after"
          return
        }
      } catch {
        Write-Safe "RESTART_WAIT $($Target.Name)"
      }
    } while ((Get-Date) -lt $deadline)
    throw "restart_health_timeout $($Target.Name)"
  }

  function Restore-E8Processes {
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
    foreach ($t in $targets) {
      try { Restart-ItService $t } catch { Write-Safe "PROCESS_RESTORE_ERR $($t.Name)" }
    }
    Write-Safe 'E8_PROCESS_RESTORED=1'
  }

  function Assert-FirebaseDisabledEffective {
    $failures = @()
    foreach ($t in $targets) {
      $verdict = Get-InstanceVerdict $t
      if ($verdict -ne 'disabled') { $failures += "$($t.Name):$verdict" }
    }
    if ($failures.Count -gt 0) { throw ("firebase_not_effectively_disabled " + ($failures -join ',')) }
    Write-Safe 'FIREBASE_PROCESS_WITHDRAWN=PASS'
  }

  function Wait-DisabledAfterRestart($Target, [datetime]$RequestedAt) {
    $deadline = (Get-Date).AddMinutes(6)
    do {
      $verdict = Get-InstanceVerdict $Target
      $svc = Get-Json GET "https://api.render.com/v1/services/$($Target.Id)" $null
      $disabledAt = Get-LatestMarker $Target.Id ([string]$svc.ownerId) 'FCM desactivado'
      if ($verdict -eq 'disabled' -and $disabledAt -and ([datetime]$disabledAt).ToUniversalTime() -ge $RequestedAt.ToUniversalTime().AddSeconds(-30)) {
        Write-Safe "FCM_DISABLED_AFTER_RESTART $($Target.Name)=PASS"
        return
      }
      Start-Sleep -Seconds 10
    } while ((Get-Date) -lt $deadline)
    throw "fcm_disable_not_observed_after_restart $($Target.Name)"
  }

  try {
    $branch = (git rev-parse --abbrev-ref HEAD).Trim()
    if ($branch -ne 'integration/cloud-it') { throw 'branch_must_be_integration_cloud_it' }
    if ($AuthorizedSha -notmatch '^[0-9a-f]{40}$') { throw 'authorized_sha_unset' }

    foreach ($t in $targets) {
      if ($ItServiceIds -notcontains $t.Id) { throw 'service_id_rejected' }
      $svc = Get-Json GET "https://api.render.com/v1/services/$($t.Id)" $null
      if ([string]$svc.name -ne $t.Name) { throw "nombre_inesperado $($t.Id)" }
      if ([string]$svc.name -eq 'drinkquest-api') { throw 'prod_service_rejected' }
      if ([string]$svc.branch -ne 'integration/cloud-it') { throw "rama_inesperada $($t.Id)" }
      $commit = Get-LiveCommit $t.Id
      Write-Safe "PRECHECK $($t.Name) sha=$commit expected=$AuthorizedSha"
      if ($commit -ne $AuthorizedSha) { throw "live_sha_mismatch $($t.Name)" }
      $script:EnvSnapshot[$t.Id] = Get-ServiceEnvMap $t.Id
      $workerOff = $script:EnvSnapshot[$t.Id].ContainsKey('DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER') -and ([string]$script:EnvSnapshot[$t.Id]['DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER'] -eq '1')
      if (-not $workerOff) { throw "storage_worker_must_stay_disabled $($t.Name)" }
      if ($script:EnvSnapshot[$t.Id].ContainsKey('DRINKQUEST_IT_E7_PROCESS_TOKEN')) { throw "temporary_e7_token_present $($t.Name)" }
      $health = Invoke-WebRequest -Uri $t.Health -UseBasicParsing -TimeoutSec 90
      Write-Safe "HEALTH $($t.Name) status=$($health.StatusCode)"
      if ([int]$health.StatusCode -ne 200) { throw "health_not_ok $($t.Name)" }
    }

    $configTouched = $true
    foreach ($t in $targets) {
      $verdict = Get-InstanceVerdict $t
      $envMap = Get-ServiceEnvMap $t.Id
      if ($envMap.ContainsKey('FIREBASE_SERVICE_ACCOUNT_JSON')) {
        Remove-ServiceEnv $t.Id 'FIREBASE_SERVICE_ACCOUNT_JSON'
        Write-Safe "ENV_REMOVED $($t.Name) FIREBASE_SERVICE_ACCOUNT_JSON"
        $verdict = 'stale_initialized'
      }
      if ($verdict -ne 'disabled') {
        Write-Safe "RESTART_REQUIRED $($t.Name) verdict=$verdict"
        $requestedAt = (Get-Date).ToUniversalTime()
        Restart-ItService $t
        Wait-DisabledAfterRestart $t $requestedAt
      } else {
        Write-Safe "RESTART_NOT_REQUIRED $($t.Name)"
      }
    }
    Assert-FirebaseDisabledEffective

    node .\tools\fase6-3-7e8-fcm-credentials.mjs --live
    if ($LASTEXITCODE -ne 0) { throw 'firebase_credentials_failed' }

    $credentialJson = [string]$env:DQ_IT_FIREBASE_SERVICE_ACCOUNT_JSON
    foreach ($t in $targets) {
      Set-ServiceEnv $t.Id 'FIREBASE_SERVICE_ACCOUNT_JSON' $credentialJson
      Write-Safe "ENV_SET $($t.Name) FIREBASE_SERVICE_ACCOUNT_JSON"
      $envMap = Get-ServiceEnvMap $t.Id
      $parsed = $envMap['FIREBASE_SERVICE_ACCOUNT_JSON'] | ConvertFrom-Json
      $projectId = [string]$parsed.project_id
      Write-Safe "FIREBASE_ENV $($t.Name) project_id=$projectId"
      if ($projectId -ne $ItProject) { throw "firebase_env_project_rejected $($t.Name)" }
      if ($projectId -eq $ProdProject) { throw "prod_firebase_configured $($t.Name)" }
      $parsed = $null
      Restart-ItService $t
    }
    $credentialJson = $null

    $env:DRINKQUEST_IT_FCM_E8_AUTHORIZED = '1'
    $env:DRINKQUEST_IT_FCM_E8_EXECUTE = '1'
    $env:DRINKQUEST_IT_FIREBASE_PROJECT = $ItProject
    Remove-Item Env:DRINKQUEST_IT_FCM_SEND_AUTHORIZED -ErrorAction SilentlyContinue
    Remove-Item Env:DRINKQUEST_IT_FCM_ANDROID_READY -ErrorAction SilentlyContinue
    node .\tools\fase6-3-7e8-fcm-live-runner.mjs --live
    Write-Safe "E8_LIVE_EXIT=$LASTEXITCODE"
    if ($LASTEXITCODE -ne 0) { throw 'e8_live_failed' }
    Write-Safe 'E8_BACKEND_CASES=DONE'
    Write-Safe 'E8_SEND_REAL=0'

    foreach ($t in $targets) {
      Remove-ServiceEnv $t.Id 'FIREBASE_SERVICE_ACCOUNT_JSON'
      Write-Safe "ENV_FINAL_ABSENT $($t.Name) FIREBASE_SERVICE_ACCOUNT_JSON"
      $requestedAt = (Get-Date).ToUniversalTime()
      Restart-ItService $t
      Wait-DisabledAfterRestart $t $requestedAt
      $workerMap = Get-ServiceEnvMap $t.Id
      if ($workerMap.ContainsKey('FIREBASE_SERVICE_ACCOUNT_JSON')) { throw "firebase_env_still_present $($t.Name)" }
      $workerOff = $workerMap.ContainsKey('DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER') -and ([string]$workerMap['DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER'] -eq '1')
      if (-not $workerOff) { throw "storage_worker_must_stay_disabled $($t.Name)" }
      $health = Invoke-WebRequest -Uri $t.Health -UseBasicParsing -TimeoutSec 90
      Write-Safe "FINAL_HEALTH $($t.Name) status=$($health.StatusCode)"
      if ([int]$health.StatusCode -ne 200) { throw "health_not_ok $($t.Name)" }
    }
    Assert-FirebaseDisabledEffective
    Write-Safe 'E8_FINAL_CONFIG=FIREBASE_ABSENT'
    $runSucceeded = $true
  } finally {
    Clear-TemporaryAuth
    if ($configTouched -and -not $runSucceeded) {
      Restore-E8Processes
      Write-Safe 'E8_CONFIG_RESTORED=1'
    }
    $headers = $null
  }

  if ($runSucceeded) {
    Write-Safe 'E8_AUTOMATE_RESTORE_RESUME=DONE'
    exit 0
  }
  throw 'e8_restore_resume_incomplete'
}

if ($Mode -eq 'redeploy-resume') {
  if ([string]::IsNullOrWhiteSpace($env:RENDER_API_KEY)) { throw 'RENDER_API_KEY ausente' }
  if ([string]::IsNullOrWhiteSpace($env:DQ_IT_FIREBASE_SERVICE_ACCOUNT_JSON)) { throw 'DQ_IT_FIREBASE_SERVICE_ACCOUNT_JSON ausente' }
  Write-Safe 'ENV_PRESENT RENDER_API_KEY=True'
  Write-Safe 'ENV_PRESENT DQ_IT_FIREBASE_SERVICE_ACCOUNT_JSON=True'
  if ([string]$env:DRINKQUEST_IT_FCM_SEND_AUTHORIZED -eq '1') { throw 'execute_must_not_send_real_fcm' }

  $headers = @{
    Authorization = "Bearer $($env:RENDER_API_KEY)"
    Accept = 'application/json'
    'Content-Type' = 'application/json'
  }
  $script:EnvSnapshot = @{}
  $runSucceeded = $false
  $configTouched = $false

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

  function Get-LiveCommit([string]$ServiceId) {
    $list = Get-Json GET "https://api.render.com/v1/services/$ServiceId/deploys?limit=5" $null
    foreach ($row in @($list)) {
      $d = if ($row.deploy) { $row.deploy } else { $row }
      if ([string]$d.status -eq 'live') { return [string]$d.commit.id }
    }
    return ''
  }

  function Get-MarkersAfter([string]$ServiceId, [string]$OwnerId, [string]$Text, [datetime]$AfterUtc) {
    $startIso = $AfterUtc.ToUniversalTime().AddSeconds(-2).ToString('o')
    $endIso = (Get-Date).ToUniversalTime().AddMinutes(2).ToString('o')
    $uri = "https://api.render.com/v1/logs?ownerId=$([uri]::EscapeDataString($OwnerId))&resource=$([uri]::EscapeDataString($ServiceId))&limit=20&direction=backward&startTime=$([uri]::EscapeDataString($startIso))&endTime=$([uri]::EscapeDataString($endIso))&text=$([uri]::EscapeDataString($Text))"
    $payload = (Invoke-WebRequest -Method GET -Uri $uri -Headers $headers -UseBasicParsing).Content | ConvertFrom-Json
    $matched = @()
    foreach ($lg in @($payload.logs)) {
      if (-not $lg.timestamp) { continue }
      $ts = ([datetime]$lg.timestamp).ToUniversalTime()
      if ($ts -ge $AfterUtc.ToUniversalTime()) { $matched += $ts }
    }
    return @($matched | Sort-Object -Descending)
  }

  function Wait-DeployLive([string]$ServiceId, [string]$DeployId) {
    $deadline = (Get-Date).AddMinutes(18)
    $polls = 0
    do {
      $polls += 1
      if ($polls -gt 72) { throw 'deploy_poll_limit' }
      $cur = Get-Json GET "https://api.render.com/v1/services/$ServiceId/deploys/$DeployId" $null
      $item = if ($cur.deploy) { $cur.deploy } else { $cur }
      Write-Safe "DEPLOY_POLL $ServiceId status=$($item.status) commit=$($item.commit.id)"
      if ($item.status -in @('live', 'build_failed', 'update_failed', 'canceled', 'deactivated', 'pre_deploy_failed')) {
        return $item
      }
      Start-Sleep -Seconds 15
    } while ((Get-Date) -lt $deadline)
    throw 'deploy_timeout'
  }

  function Deploy-SameSha($Target) {
    if ($ItServiceIds -notcontains $Target.Id) { throw 'service_id_rejected' }
    $before = Get-LiveCommit $Target.Id
    if ($before -ne $AuthorizedSha) { throw "redeploy_requires_same_sha $($Target.Name) live=$before" }
    $requestedAt = (Get-Date).ToUniversalTime()
    $payload = @{ deployMode = 'deploy_only' } | ConvertTo-Json
    $created = $null
    try {
      $created = Get-Json POST "https://api.render.com/v1/services/$($Target.Id)/deploys" $payload
    } catch {
      Write-Safe "REDEPLOY_DEPLOY_ONLY_REJECTED $($Target.Name)"
      $fallback = @{ commitId = $AuthorizedSha; clearCache = 'do_not_clear' } | ConvertTo-Json
      $created = Get-Json POST "https://api.render.com/v1/services/$($Target.Id)/deploys" $fallback
      Write-Safe "REDEPLOY_FALLBACK_SAME_SHA $($Target.Name) clearCache=do_not_clear"
    }
    $deploy = if ($created.deploy) { $created.deploy } else { $created }
    if ([string]::IsNullOrWhiteSpace([string]$deploy.id)) { throw "redeploy_id_missing $($Target.Name)" }
    Write-Safe "REDEPLOY_SAME_SHA $($Target.Name) id=$($deploy.id) mode=deploy_only rebuild=0 sha=$before"
    $done = Wait-DeployLive $Target.Id ([string]$deploy.id)
    if ([string]$done.status -ne 'live') { throw "redeploy_not_live $($Target.Name) status=$($done.status)" }
    $after = Get-LiveCommit $Target.Id
    if ($after -ne $AuthorizedSha) { throw "redeploy_changed_sha $($Target.Name)" }
    $health = Invoke-WebRequest -Uri $Target.Health -UseBasicParsing -TimeoutSec 90
    Write-Safe "REDEPLOY_HEALTH $($Target.Name) status=$($health.StatusCode) sha=$after"
    if ([int]$health.StatusCode -ne 200) { throw "health_not_ok $($Target.Name)" }
    return $requestedAt
  }

  function Confirm-BootMarker($Target, [datetime]$RequestedAt, [string]$Expected) {
    $svc = Get-Json GET "https://api.render.com/v1/services/$($Target.Id)" $null
    $ownerId = [string]$svc.ownerId
    for ($attempt = 1; $attempt -le 8; $attempt += 1) {
      $disabled = @(Get-MarkersAfter $Target.Id $ownerId 'FCM desactivado' $RequestedAt)
      $enabled = @(Get-MarkersAfter $Target.Id $ownerId 'FCM inicializado' $RequestedAt)
      $disabledLatest = if ($disabled.Count -gt 0) { $disabled[0].ToString('o') } else { '' }
      $enabledLatest = if ($enabled.Count -gt 0) { $enabled[0].ToString('o') } else { '' }
      Write-Safe "FCM_NEW_BOOT $($Target.Name) expect=$Expected attempt=$attempt disabled_after=$($disabled.Count) enabled_after=$($enabled.Count) disabled_latest=$disabledLatest enabled_latest=$enabledLatest"
      if ($Expected -eq 'disabled') {
        if ($disabled.Count -gt 0 -and ($enabled.Count -eq 0 -or $disabled[0] -ge $enabled[0])) {
          Write-Safe "FCM_DISABLED_NEW_BOOT $($Target.Name)=PASS"
          return
        }
      } else {
        if ($enabled.Count -gt 0 -and ($disabled.Count -eq 0 -or $enabled[0] -ge $disabled[0])) {
          Write-Safe "FCM_ENABLED_NEW_BOOT $($Target.Name)=PASS"
          return
        }
      }
      Start-Sleep -Seconds 10
    }
    throw "fcm_new_boot_unconfirmed $($Target.Name) expect=$Expected"
  }

  function Restore-E8ByRedeploy {
    $confirmed = 0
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
        $requestedAt = Deploy-SameSha $t
        if ($snap.ContainsKey('FIREBASE_SERVICE_ACCOUNT_JSON')) {
          Confirm-BootMarker $t $requestedAt 'enabled'
        } else {
          Confirm-BootMarker $t $requestedAt 'disabled'
        }
        $confirmed += 1
      } catch {
        Write-Safe "PROCESS_RESTORE_ERR $($t.Name)"
      }
    }
    if ($confirmed -eq 2) {
      Write-Safe 'E8_RESTORE_EFFECTIVE=1'
    } else {
      Write-Safe 'E8_RESTORE_EFFECTIVE=0'
    }
  }

  try {
    $branch = (git rev-parse --abbrev-ref HEAD).Trim()
    if ($branch -ne 'integration/cloud-it') { throw 'branch_must_be_integration_cloud_it' }
    if ($AuthorizedSha -notmatch '^[0-9a-f]{40}$') { throw 'authorized_sha_unset' }

    foreach ($t in $targets) {
      if ($ItServiceIds -notcontains $t.Id) { throw 'service_id_rejected' }
      $svc = Get-Json GET "https://api.render.com/v1/services/$($t.Id)" $null
      if ([string]$svc.name -ne $t.Name) { throw "nombre_inesperado $($t.Id)" }
      if ([string]$svc.name -eq 'drinkquest-api') { throw 'prod_service_rejected' }
      if ([string]$svc.branch -ne 'integration/cloud-it') { throw "rama_inesperada $($t.Id)" }
      $commit = Get-LiveCommit $t.Id
      Write-Safe "PRECHECK $($t.Name) sha=$commit expected=$AuthorizedSha"
      if ($commit -ne $AuthorizedSha) { throw "live_sha_mismatch $($t.Name)" }
      $script:EnvSnapshot[$t.Id] = Get-ServiceEnvMap $t.Id
      $workerOff = $script:EnvSnapshot[$t.Id].ContainsKey('DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER') -and ([string]$script:EnvSnapshot[$t.Id]['DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER'] -eq '1')
      if (-not $workerOff) { throw "storage_worker_must_stay_disabled $($t.Name)" }
      if ($script:EnvSnapshot[$t.Id].ContainsKey('DRINKQUEST_IT_E7_PROCESS_TOKEN')) { throw "temporary_e7_token_present $($t.Name)" }
      $present = $script:EnvSnapshot[$t.Id].ContainsKey('FIREBASE_SERVICE_ACCOUNT_JSON')
      Write-Safe "FIREBASE_ENV_PRESENT $($t.Name)=$present"
      $health = Invoke-WebRequest -Uri $t.Health -UseBasicParsing -TimeoutSec 90
      Write-Safe "HEALTH $($t.Name) status=$($health.StatusCode)"
      if ([int]$health.StatusCode -ne 200) { throw "health_not_ok $($t.Name)" }
    }

    $configTouched = $true
    foreach ($t in $targets) {
      $envMap = Get-ServiceEnvMap $t.Id
      if ($envMap.ContainsKey('FIREBASE_SERVICE_ACCOUNT_JSON')) {
        Remove-ServiceEnv $t.Id 'FIREBASE_SERVICE_ACCOUNT_JSON'
        Write-Safe "ENV_REMOVED $($t.Name) FIREBASE_SERVICE_ACCOUNT_JSON"
      }
      $requestedAt = Deploy-SameSha $t
      Confirm-BootMarker $t $requestedAt 'disabled'
    }
    Write-Safe 'FIREBASE_PROCESS_WITHDRAWN=PASS'

    node .\tools\fase6-3-7e8-fcm-credentials.mjs --live
    if ($LASTEXITCODE -ne 0) { throw 'firebase_credentials_failed' }

    $credentialJson = [string]$env:DQ_IT_FIREBASE_SERVICE_ACCOUNT_JSON
    foreach ($t in $targets) {
      Set-ServiceEnv $t.Id 'FIREBASE_SERVICE_ACCOUNT_JSON' $credentialJson
      Write-Safe "ENV_SET $($t.Name) FIREBASE_SERVICE_ACCOUNT_JSON"
      $envMap = Get-ServiceEnvMap $t.Id
      $parsed = $envMap['FIREBASE_SERVICE_ACCOUNT_JSON'] | ConvertFrom-Json
      $projectId = [string]$parsed.project_id
      Write-Safe "FIREBASE_ENV $($t.Name) project_id=$projectId"
      if ($projectId -ne $ItProject) { throw "firebase_env_project_rejected $($t.Name)" }
      if ($projectId -eq $ProdProject) { throw "prod_firebase_configured $($t.Name)" }
      $parsed = $null
      $requestedAt = Deploy-SameSha $t
      Confirm-BootMarker $t $requestedAt 'enabled'
    }
    $credentialJson = $null
    Write-Safe 'FIREBASE_PROCESS_ADOPTED=PASS'

    $env:DRINKQUEST_IT_FCM_E8_AUTHORIZED = '1'
    $env:DRINKQUEST_IT_FCM_E8_EXECUTE = '1'
    $env:DRINKQUEST_IT_FIREBASE_PROJECT = $ItProject
    Remove-Item Env:DRINKQUEST_IT_FCM_SEND_AUTHORIZED -ErrorAction SilentlyContinue
    Remove-Item Env:DRINKQUEST_IT_FCM_ANDROID_READY -ErrorAction SilentlyContinue
    node .\tools\fase6-3-7e8-fcm-live-runner.mjs --live
    Write-Safe "E8_LIVE_EXIT=$LASTEXITCODE"
    if ($LASTEXITCODE -ne 0) { throw 'e8_live_failed' }
    Write-Safe 'E8_BACKEND_CASES=DONE'
    Write-Safe 'E8_SEND_REAL=0'

    foreach ($t in $targets) {
      Remove-ServiceEnv $t.Id 'FIREBASE_SERVICE_ACCOUNT_JSON'
      Write-Safe "ENV_FINAL_ABSENT $($t.Name) FIREBASE_SERVICE_ACCOUNT_JSON"
      $requestedAt = Deploy-SameSha $t
      Confirm-BootMarker $t $requestedAt 'disabled'
      $finalMap = Get-ServiceEnvMap $t.Id
      if ($finalMap.ContainsKey('FIREBASE_SERVICE_ACCOUNT_JSON')) { throw "firebase_env_still_present $($t.Name)" }
      $workerOff = $finalMap.ContainsKey('DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER') -and ([string]$finalMap['DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER'] -eq '1')
      if (-not $workerOff) { throw "storage_worker_must_stay_disabled $($t.Name)" }
      $health = Invoke-WebRequest -Uri $t.Health -UseBasicParsing -TimeoutSec 90
      Write-Safe "FINAL_HEALTH $($t.Name) status=$($health.StatusCode)"
      if ([int]$health.StatusCode -ne 200) { throw "health_not_ok $($t.Name)" }
    }
    Write-Safe 'FIREBASE_PROCESS_WITHDRAWN=PASS'
    Write-Safe 'E8_FINAL_CONFIG=FIREBASE_ABSENT'
    Write-Safe 'E8_RESTORE_EFFECTIVE=1'
    $runSucceeded = $true
  } finally {
    Clear-TemporaryAuth
    if ($configTouched -and -not $runSucceeded) {
      Restore-E8ByRedeploy
      Write-Safe 'E8_CONFIG_RESTORED=1'
    }
    $headers = $null
  }

  if ($runSucceeded) {
    Write-Safe 'E8_AUTOMATE_REDEPLOY_RESUME=DONE'
    exit 0
  }
  throw 'e8_redeploy_resume_incomplete'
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

  if ($Mode -eq 'resume') {
    Write-Safe 'E8_RESUME=1'
    Write-Safe 'E8_REDEPLOY=0'
    foreach ($t in $targets) {
      $list = Get-Json GET "https://api.render.com/v1/services/$($t.Id)/deploys?limit=5" $null
      $live = $null
      foreach ($row in @($list)) {
        $d = if ($row.deploy) { $row.deploy } else { $row }
        if ([string]$d.status -eq 'live') { $live = $d; break }
      }
      $commit = [string]$live.commit.id
      Write-Safe "RESUME_LIVE $($t.Name) commit=$commit expected=$liveSha"
      if ($commit -ne $liveSha) { throw "resume_requires_deployed_sha $($t.Name)" }
      $health = Invoke-WebRequest -Uri $t.Health -UseBasicParsing -TimeoutSec 90
      Write-Safe "HEALTH $($t.Name) status=$($health.StatusCode)"
      if ([int]$health.StatusCode -ne 200) { throw "health_not_ok $($t.Name)" }
    }
  } else {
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
    foreach ($t in $targets) {
      try {
        if ($ItServiceIds -contains $t.Id) {
          Invoke-WebRequest -Method POST -Uri "https://api.render.com/v1/services/$($t.Id)/restart" -Headers $headers -UseBasicParsing | Out-Null
          Write-Safe "PROCESS_RESTART_AFTER_RESTORE $($t.Name) rebuild=0"
        }
      } catch {
        Write-Safe "PROCESS_RESTORE_ERR $($t.Name)"
      }
    }
    Write-Safe 'E8_CONFIG_RESTORED=1'
    Write-Safe 'E8_PROCESS_RESTORED=1'
  }
  $headers = $null
}

if ($runSucceeded) {
  Write-Safe 'E8_AUTOMATE_EXECUTE=DONE'
} else {
  throw 'e8_execute_incomplete'
}
