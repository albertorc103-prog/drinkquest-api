#Requires -Version 5.1
# Automatización E.9 / E.9.6 Stripe Test Mode (Sandbox DrinkQuest) — solo IT.
# Offline por defecto. No imprime secretos. No muta históricos.
# Execute / credentials-check / backup-execute requieren autorización explícita posterior.
param(
  [ValidateSet(
    'offline',
    'credentials-check',
    'backup-prepare',
    'backup-execute',
    'revalidate-backup',
    'migrate-precheck',
    'migrate-execute',
    'deploy-prepare',
    'deploy-execute',
    'deploy-resume',
    'pg-session-prepare',
    'pg-session-check',
    'pg-revoke-prepare',
    'stripe-final-prepare',
    'schedule-diag-prepare',
    'schedule-recover-prepare',
    'residual-pm-prepare',
    'residual-pm-detach-prepare',
    'residual-pm-detach-execute',
    'restore-verify-prepare',
    'publication-preflight',
    'e9-10-prepare',
    'execute',
    'restore-resume'
  )]
  [string]$Mode = 'offline'
)

$ErrorActionPreference = 'Stop'
Set-Location 'C:\Users\Beto\Documents\vesper\backend'

$AuthorizedShaIt01 = 'e294a4d6d3d36ea701177827579c6195ca43e3fa'
$AuthorizedShaIt02 = '5fd345f7a9ca824104ff528b72a5535d0086dea9'
$ItServiceIds = @('srv-dccos7brjlhs739od40g', 'srv-dcg06dks728c73eou7ug')
$targets = @(
  @{ Name = 'drinkquest-api-integration-test-01'; Id = 'srv-dccos7brjlhs739od40g'; Health = 'https://drinkquest-api-integration-test-01.onrender.com/api/v1/health'; Role = 'it01' },
  @{ Name = 'drinkquest-api-integration-test-02'; Id = 'srv-dcg06dks728c73eou7ug'; Health = 'https://drinkquest-api-integration-test-02.onrender.com/api/v1/health'; Role = 'it02' }
)
$ExpectedPrices = @{
  EXPLORER     = 'price_1TpzXk3bZf7cqrTscPlvWVTe'
  INTERMEDIATE = 'price_1TpzaG3bZf7cqrTs0KmSStHJ'
  LEGEND       = 'price_1Tpzbi3bZf7cqrTswAMvRjjW'
}
$E9WebhookName = 'DrinkQuest Integration E9'
$E9WebhookUrl = 'https://drinkquest-api-integration-test-01.onrender.com/api/v1/webhooks/stripe'
$ProdWebhookUrl = 'https://drinkquest-api.onrender.com/api/v1/webhooks/stripe'
$AuthorizedStripeAccountId = 'acct_1Tpypj3bZf7cqrTs'
$AuthorizedStripeAccountFp = 'd2cc505bf840'
$AuthorizedE9WebhookEndpointId = 'we_1UnKJO3bZf7cqrTsyCD5SQdC'
$PinnedPgHost = 'dpg-dc70vra9lscs73br5j0g-a.ohio-postgres.render.com'
$PinnedPgDb = 'drinkquest_integration_test'
$PinnedPgUser = 'drinkquest_test_v2'

function Write-Safe([string]$Message) { Write-Host $Message }

function Clear-TemporaryAuth {
  foreach ($name in @(
    'DRINKQUEST_IT_STRIPE_E9_AUTHORIZED',
    'DRINKQUEST_IT_STRIPE_E9_EXECUTE',
    'DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED',
    'DRINKQUEST_IT_STRIPE_E9_CREDENTIALS_CHECK',
    'DRINKQUEST_IT_STRIPE_E9_RESTORE',
    'DRINKQUEST_IT_STRIPE_E9_CLEANUP',
    'DRINKQUEST_IT_BACKUP_AUTHORIZED',
    'DRINKQUEST_IT_WRITE_AUTHORIZED',
    'DRINKQUEST_IT_MIGRATE_PRECHECK',
    'DRINKQUEST_IT_MIGRATE_PROFILE',
    'DRINKQUEST_IT_PREFLIGHT_PROFILE',
    'DRINKQUEST_IT_DEPLOY_AUTHORIZED',
    'DRINKQUEST_IT_E9_DEPLOY_AUTHORIZED',
    'DRINKQUEST_IT_PG_SESSION_CHECK_AUTHORIZED',
    'DRINKQUEST_IT_PG_REVOKE_AUTHORIZED',
    'DRINKQUEST_IT_PG_GO_REVOKE',
    'DRINKQUEST_IT_PG_FIREWALL_AUTHORIZED',
    'DRINKQUEST_IT_STRIPE_E9_FINAL_AUTHORIZED',
    'DRINKQUEST_IT_STRIPE_E9_PM_DIAG_AUTHORIZED',
    'DRINKQUEST_IT_STRIPE_E9_PM_DETACH_AUTHORIZED',
    'DRINKQUEST_IT_STRIPE_E9_PM_DETACH_EXECUTE',
    'DRINKQUEST_IT_STRIPE_E9_PM_DETACH_ONLY_ID',
    'DRINKQUEST_IT_STRIPE_E9_PM_DETACH_VERIFIED',
    'DRINKQUEST_IT_STRIPE_E9_PM_DETACHED_ATTESTED',
    'DRINKQUEST_IT_STRIPE_E9_MANIFEST_RECONCILE_AUTHORIZED',
    'DQ_IT_STRIPE_SECRET_KEY',
    'DQ_IT_STRIPE_WEBHOOK_SECRET'
  )) {
    Remove-Item "Env:$name" -ErrorAction SilentlyContinue
  }
  Write-Safe 'E9_TEMPORARY_AUTH_CLEARED=1'
}

function Assert-OfflineGuards {
  if ($AuthorizedShaIt01 -notmatch '^[0-9a-f]{40}$') { throw 'authorized_sha_it01_unset' }
  if ($AuthorizedShaIt02 -notmatch '^[0-9a-f]{40}$') { throw 'authorized_sha_it02_unset' }
  if ($AuthorizedShaIt01 -eq $AuthorizedShaIt02) {
    Write-Safe 'E9_SHA_NOTE=independent_it01_it02_expected_during_e9_prep'
  }
  foreach ($t in $targets) {
    if ($ItServiceIds -notcontains $t.Id) { throw 'service_id_rejected' }
    if ($t.Name -eq 'drinkquest-api') { throw 'prod_service_rejected' }
    if ($t.Health -notmatch 'integration-test-0[12]\.onrender\.com') { throw 'health_must_be_it' }
  }
  if ($ExpectedPrices.EXPLORER -notmatch '^price_') { throw 'explorer_price_shape' }
  if ($ExpectedPrices.INTERMEDIATE -notmatch '^price_') { throw 'mixologist_price_shape' }
  if ($ExpectedPrices.LEGEND -notmatch '^price_') { throw 'legend_price_shape' }
  if ($E9WebhookUrl -notmatch 'integration-test-01') { throw 'e9_webhook_must_target_it01' }
  if ($E9WebhookUrl -match [regex]::Escape($ProdWebhookUrl)) { throw 'e9_webhook_must_not_be_prod' }
  if ($AuthorizedStripeAccountId -ne 'acct_1Tpypj3bZf7cqrTs') { throw 'stripe_account_id_pin_unset' }
  if ($AuthorizedStripeAccountFp -ne 'd2cc505bf840') { throw 'stripe_account_fp_pin_unset' }
  if ($AuthorizedE9WebhookEndpointId -ne 'we_1UnKJO3bZf7cqrTsyCD5SQdC') { throw 'e9_webhook_endpoint_id_pin_unset' }

  node .\tools\fase6-3-7e9-stripe-prep.mjs
  if ($LASTEXITCODE -ne 0) { throw 'offline_prep_failed' }
  node .\tools\fase6-3-7e9-stripe-credentials.mjs offline
  if ($LASTEXITCODE -ne 0) { throw 'offline_credentials_failed' }
  node .\tools\fase6-3-7e9-stripe-manifest.mjs
  if ($LASTEXITCODE -ne 0) { throw 'offline_manifest_failed' }
  node .\tools\fase6-3-7e9-stripe-test-clocks.mjs
  if ($LASTEXITCODE -ne 0) { throw 'offline_test_clocks_failed' }
  node .\tools\fase6-3-7e9-stripe-live-runner.mjs offline
  if ($LASTEXITCODE -ne 0) { throw 'offline_live_runner_failed' }
  node .\tools\fase6-3-7e9-6-migrate-precheck.mjs offline
  if ($LASTEXITCODE -ne 0) { throw 'offline_migrate_precheck_failed' }
  node .\tools\fase6-3-7e9-7-grouped-deploy-offline.mjs
  if ($LASTEXITCODE -ne 0) { throw 'offline_grouped_deploy_failed' }
  node .\tools\fase6-3-7e9-7-render-response.mjs
  if ($LASTEXITCODE -ne 0) { throw 'offline_render_response_failed' }
  node .\tools\fase6-3-7e9-6-pg-user-rotation-offline.mjs
  if ($LASTEXITCODE -ne 0) { throw 'offline_pg_rotation_failed' }
  node .\tools\fase6-3-7e9-8-pg-session-check.mjs offline
  if ($LASTEXITCODE -ne 0) { throw 'offline_pg_session_failed' }
  node .\tools\fase6-3-7e9-9-schedule-recovery.mjs offline
  if ($LASTEXITCODE -ne 0) { throw 'offline_schedule_recovery_failed' }
  node .\tools\fase6-3-7e9-9-1-residual-and-preflight.mjs offline
  if ($LASTEXITCODE -ne 0) { throw 'offline_residual_preflight_failed' }
  node .\tools\fase6-3-7e9-10-final-revalidation.mjs offline
  if ($LASTEXITCODE -ne 0) { throw 'offline_e9_10_final_revalidation_failed' }

  $scriptText = Get-Content -Raw '.\tools\fase6-3-7e9-stripe-automate.ps1'
  if ($scriptText -notmatch "Mode -eq 'credentials-check'") { throw 'credentials_check_mode_missing' }
  if ($scriptText -notmatch "Mode -eq 'execute'") { throw 'execute_mode_missing' }
  if ($scriptText -notmatch "Mode -eq 'restore-resume'") { throw 'restore_resume_mode_missing' }
  if ($scriptText -notmatch "Mode -eq 'backup-prepare'") { throw 'backup_prepare_mode_missing' }
  if ($scriptText -notmatch "Mode -eq 'backup-execute'") { throw 'backup_execute_mode_missing' }
  if ($scriptText -notmatch "Mode -eq 'migrate-precheck'") { throw 'migrate_precheck_mode_missing' }
  if ($scriptText -notmatch "Mode -eq 'revalidate-backup'") { throw 'revalidate_backup_mode_missing' }
  if ($scriptText -notmatch "Mode -eq 'migrate-execute'") { throw 'migrate_execute_mode_missing' }
  if ($scriptText -notmatch "Mode -eq 'deploy-prepare'") { throw 'deploy_prepare_mode_missing' }
  if ($scriptText -notmatch "Mode -eq 'deploy-execute'") { throw 'deploy_execute_mode_missing' }
  if ($scriptText -notmatch "Mode -eq 'deploy-resume'") { throw 'deploy_resume_mode_missing' }
  if ($scriptText -notmatch "Mode -eq 'pg-session-prepare'") { throw 'pg_session_prepare_mode_missing' }
  if ($scriptText -notmatch "Mode -eq 'pg-session-check'") { throw 'pg_session_check_mode_missing' }
  if ($scriptText -notmatch "Mode -eq 'pg-revoke-prepare'") { throw 'pg_revoke_prepare_mode_missing' }
  if ($scriptText -notmatch "Mode -eq 'stripe-final-prepare'") { throw 'stripe_final_prepare_mode_missing' }
  if ($scriptText -notmatch "Mode -eq 'schedule-diag-prepare'") { throw 'schedule_diag_prepare_mode_missing' }
  if ($scriptText -notmatch "Mode -eq 'schedule-recover-prepare'") { throw 'schedule_recover_prepare_mode_missing' }
  if ($scriptText -notmatch "Mode -eq 'residual-pm-prepare'") { throw 'residual_pm_prepare_mode_missing' }
  if ($scriptText -notmatch "Mode -eq 'residual-pm-detach-prepare'") { throw 'residual_pm_detach_prepare_mode_missing' }
  if ($scriptText -notmatch "Mode -eq 'residual-pm-detach-execute'") { throw 'residual_pm_detach_execute_mode_missing' }
  if ($scriptText -notmatch "Mode -eq 'restore-verify-prepare'") { throw 'restore_verify_prepare_mode_missing' }
  if ($scriptText -notmatch "Mode -eq 'publication-preflight'") { throw 'publication_preflight_mode_missing' }
  if ($scriptText -notmatch "Mode -eq 'e9-10-prepare'") { throw 'e9_10_prepare_mode_missing' }
  if ($scriptText -notmatch 'e294a4d6d3d36ea701177827579c6195ca43e3fa') { throw 'authorized_sha_it01_e97_missing' }
  $groupedText = Get-Content -Raw '.\tools\fase6-3-7e9-7-grouped-deploy.ps1'
  if ($groupedText -notmatch 'function Test-HasProp') { throw 'strictmode_safe_unwrap_missing' }
  if ($groupedText -notmatch 'function Get-RenderDeploy') { throw 'get_render_deploy_missing' }
  if ($groupedText -match 'if \(\$created1\.deploy\)') { throw 'bare_created1_deploy_access_forbidden' }
  if ($scriptText -notmatch 'historical_legend_subs|HISTORICAL') { throw 'historical_preserve_guard_missing' }
  if ($scriptText -notmatch 'sk_live_' -or $scriptText -notmatch 'rk_live_') { throw 'live_key_block_missing' }
  if ($scriptText -notmatch 'rk_test_') { throw 'restricted_test_key_support_missing' }
  if ($scriptText -notmatch 'prod_sandbox_webhook|PROD_WEBHOOK') { throw 'prod_webhook_guard_missing' }
  if ($scriptText -notmatch 'acct_1Tpypj3bZf7cqrTs') { throw 'account_id_pin_missing_in_script' }
  if ($scriptText -notmatch 'we_1UnKJO3bZf7cqrTsyCD5SQdC') { throw 'webhook_id_pin_missing_in_script' }
  if ($scriptText -notmatch 'TEST_CLOCKS') { throw 'test_clocks_marker_missing' }
  if ($scriptText -match 'git add \.') { throw 'git_add_dot_forbidden' }

  Write-Safe "AUTHORIZED_SHA_IT01=$AuthorizedShaIt01"
  Write-Safe "AUTHORIZED_SHA_IT02=$AuthorizedShaIt02"
  Write-Safe "AUTHORIZED_STRIPE_ACCOUNT_ID=$AuthorizedStripeAccountId"
  Write-Safe "AUTHORIZED_STRIPE_ACCOUNT_FP=$AuthorizedStripeAccountFp"
  Write-Safe "AUTHORIZED_E9_WEBHOOK_ENDPOINT_ID=$AuthorizedE9WebhookEndpointId"
  Write-Safe "PINNED_PG_HOST=$PinnedPgHost"
  Write-Safe "PINNED_PG_DB=$PinnedPgDb"
  Write-Safe "PINNED_PG_USER=$PinnedPgUser"
  Write-Safe 'STRIPE_MODE=test_sandbox_only'
  Write-Safe 'STRIPE_KEY_ALLOW=sk_test_,rk_test_'
  Write-Safe 'STRIPE_KEY_DENY=sk_live_,rk_live_,pk_test_,pk_live_'
  Write-Safe 'LIVE_KEY_BLOCKED=1'
  Write-Safe 'RESTRICTED_TEST_KEY_SUPPORTED=1'
  Write-Safe 'HISTORICAL_RESOURCES_PROTECTED=1'
  Write-Safe 'HISTORICAL_LEGEND_SUBS_PRESERVED=1'
  Write-Safe 'E9_WEBHOOK_STARTS_DISABLED=1'
  Write-Safe 'E9_WEBHOOK_EVENTS_REQUIRED_COUNT=8'
  Write-Safe 'TEST_CLOCKS_IN_RUNNER=1'
  Write-Safe 'TEST_CLOCKS_PERMISSION=Test_Clocks_Read_Write'
  Write-Safe 'APP_CLOCK_IT=DRINKQUEST_IT_CLOCK_OFFSET_MS'
  Write-Safe 'SERVER_WALL_CLOCK_UNTOUCHED=1'
  Write-Safe 'MANIFEST_CLEANUP=1'
  Write-Safe 'PROD_WEBHOOK_MUST_BE_DISABLED_BEFORE_EVENTS=1'
  Write-Safe 'NO_EVENT_REPLAY_TO_PRODUCTION=1'
  Write-Safe 'COMMERCIAL_POLICIES_IMPLEMENTED_OFFLINE=1'
  Write-Safe 'BAR_TRIAL_ENABLED_DEFAULT=0'
  Write-Safe 'EXECUTE_BLOCKED=1'
  Write-Safe 'RENDER_MUTATION_DEFAULT=0'
  Write-Safe 'STRIPE_MUTATION_DEFAULT=0'
  Write-Safe 'DEPLOY_NOT_PERFORMED=1'
  Write-Safe 'OFFLINE_E9_STRIPE_AUTOMATE=PASS'
}

function Write-CommercialDecisions {
  Write-Safe 'DEC_APPROVED=TRIAL-01..07'
  Write-Safe 'DEC_APPROVED=DEC-02_UPGRADE_PRORATION'
  Write-Safe 'DEC_APPROVED=DEC-03_DOWNGRADE_SCHEDULE'
  Write-Safe 'DEC_APPROVED=DEC-04_CANCEL_PERIOD_END'
  Write-Safe 'DEC_APPROVED=DEC-05_UPGRADE_REJECT_KEEP_PLAN'
  Write-Safe 'DEC_APPROVED=DEC-06_GRACE_7D'
  Write-Safe 'DEC_APPROVED=DEC-07_BAR_DELETE_CANCEL'
  Write-Safe 'DEC_APPROVED=DEC-08_MANUAL_REFUNDS'
  Write-Safe 'DEC_OPEN=DEC-09_IVA_PENDING_ACCOUNTANT'
  Write-Safe 'DEC_LIMITATION=trial_identity_post_hard_delete_googlePlaceId_or_barId_hash'
}

function Write-MatrixPrepared {
  Write-Safe 'E9_MATRIX_GROUPS=A,T,B,C,D,E,F,G,H,I'
  Write-Safe 'E9_MATRIX_GROUPED=G-A,G-T-CLOCK,G-T-APP,G-T-INTERACTIVE,G-C,G-D,G-E,G-G,G-H,G-I'
  Write-Safe 'E9_MATRIX_TRIAL=E9-T01..E9-T15'
  Write-Safe 'E9_MATRIX_CORE=E9-A01..A06,C01..C04,D01..D03,E01..E03,F01..F04,G01..G03,H01..H03,I01,CLEAN'
  Write-Safe 'E9_WEBHOOK_EVENT_GAP=none'
  Write-Safe 'E9_CHECKOUT_INTERACTIVE=G-T-INTERACTIVE(T04-T08,B06);C04_SCA_may_be_manual'
  Write-Safe 'E9_SUBSCRIPTION_CLOCK=G-T-CLOCK,G-C,G-D,G-E'
  Write-Safe 'E9_APP_CLOCK_GRACE=G-T-APP'
  Write-Safe 'E9_CLOSURE_STEPS=pending_events_review,disable_e9_webhook,restore_prior_webhook_disabled_or_as_authorized,no_replay_to_prod'
  Write-Safe 'E9_DEPLOYS_PLANNED=3 (IT-01 publish E9.7 + IT-02 deploy_only + IT-01 restore flags later)'
  Write-Safe 'E9_7_GROUPED_DEPLOYS_MIN=2'
}

if ($Mode -eq 'offline') {
  Assert-OfflineGuards
  Write-CommercialDecisions
  Write-MatrixPrepared
  Write-Safe 'E9_AUTOMATE_OFFLINE=DONE'
  exit 0
}

if ($Mode -eq 'backup-prepare') {
  Write-Safe 'E9_MODE=backup-prepare'
  Write-Safe "PINNED_PG_HOST=$PinnedPgHost"
  Write-Safe "PINNED_PG_DB=$PinnedPgDb"
  Write-Safe "PINNED_PG_USER=$PinnedPgUser"
  Write-Safe 'PREFLIGHT_PROFILE=E9'
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e9-6-backup-it.ps1 -OfflineSimulation
  if ($LASTEXITCODE -ne 0) { throw 'backup_prepare_failed' }
  Write-Safe 'E9_AUTOMATE_BACKUP_PREPARE=DONE'
  exit 0
}

if ($Mode -eq 'backup-execute') {
  Write-Safe 'E9_MODE=backup-execute'
  Write-Safe 'E9_SCOPE=IT_POSTGRES_ONLY'
  Write-Safe "PINNED_PG_HOST=$PinnedPgHost"
  Write-Safe "PINNED_PG_DB=$PinnedPgDb"
  Write-Safe "PINNED_PG_USER=$PinnedPgUser"
  Write-Safe 'PREFLIGHT_PROFILE=E9'
  Write-Safe 'PREFLIGHT_BASELINE=60'
  Write-Safe 'PREFLIGHT_PENDING=20261216120000_e93_commercial_policies,20261216140000_e94_trial_eligibility'
  Write-Safe 'HINT=copy_external_IT_URL_to_clipboard_then_run'
  if ([string]$env:DRINKQUEST_IT_BACKUP_AUTHORIZED -ne '1') {
    Clear-TemporaryAuth
    throw 'backup_execute_not_authorized'
  }
  if ([string]$env:DRINKQUEST_IT_WRITE_AUTHORIZED -eq '1') {
    Clear-TemporaryAuth
    throw 'backup_must_not_enable_write'
  }
  try {
    powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e9-6-backup-it.ps1 -ExecuteBackup
    if ($LASTEXITCODE -ne 0) { throw 'backup_execute_failed' }
    Write-Safe 'E9_AUTOMATE_BACKUP_EXECUTE=DONE'
  } finally {
    Remove-Item Env:DRINKQUEST_IT_BACKUP_AUTHORIZED -ErrorAction SilentlyContinue
    Remove-Item Env:DRINKQUEST_TEST_DATABASE_URL -ErrorAction SilentlyContinue
    Remove-Item Env:DRINKQUEST_IT_PREFLIGHT_PROFILE -ErrorAction SilentlyContinue
  }
  exit 0
}

if ($Mode -eq 'revalidate-backup') {
  Write-Safe 'E9_MODE=revalidate-backup'
  Write-Safe 'E9_NO_NEW_DUMP=1'
  node .\tools\fase6-3-7e9-6-revalidate-backup.mjs
  if ($LASTEXITCODE -ne 0) { throw 'revalidate_backup_failed' }
  Write-Safe 'E9_AUTOMATE_REVALIDATE_BACKUP=DONE'
  exit 0
}

if ($Mode -eq 'migrate-precheck') {
  Write-Safe 'E9_MODE=migrate-precheck'
  Write-Safe 'E9_MIGRATE_APPLY=0'
  Write-Safe 'MIGRATE_PROFILE=E9'
  node .\tools\fase6-3-7e9-6-migrate-precheck.mjs offline
  if ($LASTEXITCODE -ne 0) { throw 'migrate_precheck_offline_failed' }
  $env:DRINKQUEST_IT_MIGRATE_PROFILE = 'E9'
  if (-not $env:DRINKQUEST_IT_EXPECTED_HEAD) {
    $env:DRINKQUEST_IT_EXPECTED_HEAD = (git rev-parse HEAD).Trim()
  }
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e9-6-run-migrate-it.ps1 -OfflineSimulation
  if ($LASTEXITCODE -ne 0) { throw 'migrate_offline_simulation_failed' }
  if ([string]$env:DRINKQUEST_IT_MIGRATE_PRECHECK -eq '1') {
    node .\tools\fase6-3-7e9-6-migrate-precheck.mjs remote-hint
    if ($LASTEXITCODE -ne 0) { throw 'migrate_precheck_remote_hint_failed' }
  }
  Write-Safe 'E9_AUTOMATE_MIGRATE_PRECHECK=DONE'
  Write-Safe 'E9_MIGRATE_APPLY_REQUIRES=backup_manifest_ok+DRINKQUEST_IT_WRITE_AUTHORIZED=1+owner_GO'
  exit 0
}

if ($Mode -eq 'migrate-execute') {
  Write-Safe 'E9_MODE=migrate-execute'
  Write-Safe 'MIGRATE_PROFILE=E9'
  Write-Safe 'PREFLIGHT_BEFORE=E9'
  Write-Safe 'POSTVALIDATE=E9_applied_62'
  Write-Safe 'PREFLIGHT_AFTER=E9_POST'
  Write-Safe 'IT02_DEPLOY=0'
  if ([string]$env:DRINKQUEST_IT_WRITE_AUTHORIZED -ne '1') {
    Clear-TemporaryAuth
    throw 'migrate_execute_not_authorized'
  }
  if ([string]::IsNullOrWhiteSpace($env:DRINKQUEST_IT_EXPECTED_HEAD)) {
    Clear-TemporaryAuth
    throw 'DRINKQUEST_IT_EXPECTED_HEAD requerido'
  }
  try {
    powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e9-6-run-migrate-it.ps1 -ExecuteMigration -ExpectedHead $env:DRINKQUEST_IT_EXPECTED_HEAD
    if ($LASTEXITCODE -ne 0) { throw 'migrate_execute_failed' }
    Write-Safe 'E9_AUTOMATE_MIGRATE_EXECUTE=DONE'
  } finally {
    Remove-Item Env:DRINKQUEST_IT_WRITE_AUTHORIZED -ErrorAction SilentlyContinue
    Remove-Item Env:DRINKQUEST_TEST_DATABASE_URL -ErrorAction SilentlyContinue
    Remove-Item Env:DRINKQUEST_IT_MIGRATE_PROFILE -ErrorAction SilentlyContinue
    Remove-Item Env:DRINKQUEST_IT_PREFLIGHT_PROFILE -ErrorAction SilentlyContinue
  }
  exit 0
}

if ($Mode -eq 'credentials-check') {
  Write-Safe 'E9_MODE=credentials-check'
  Write-Safe 'E9_MUTATIONS=0'
  Write-Safe 'HISTORICAL_LEGEND_SUBS_PRESERVED=1'
  if ([string]$env:DRINKQUEST_IT_STRIPE_E9_CREDENTIALS_CHECK -ne '1') {
    Clear-TemporaryAuth
    throw 'credentials_check_not_authorized_in_this_window'
  }
  if ([string]$env:DRINKQUEST_IT_STRIPE_E9_EXECUTE -eq '1' -or [string]$env:DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED -eq '1') {
    Clear-TemporaryAuth
    throw 'credentials_check_must_not_enable_execute'
  }
  $secretPresent = -not [string]::IsNullOrWhiteSpace($env:DQ_IT_STRIPE_SECRET_KEY)
  Write-Safe "ENV_PRESENT DQ_IT_STRIPE_SECRET_KEY=$secretPresent"
  if (-not $secretPresent) { throw 'DQ_IT_STRIPE_SECRET_KEY ausente' }
  $key = [string]$env:DQ_IT_STRIPE_SECRET_KEY
  if ($key -like 'sk_live_*' -or $key -like 'rk_live_*') { throw 'stripe_live_key_blocked' }
  if ($key -like 'pk_test_*' -or $key -like 'pk_live_*') { throw 'stripe_publishable_key_blocked' }
  $isSecretTest = $key -like 'sk_test_*'
  $isRestrictedTest = $key -like 'rk_test_*'
  if (-not $isSecretTest -and -not $isRestrictedTest) { throw 'stripe_key_format_unauthorized' }
  if ($isRestrictedTest) { Write-Safe 'STRIPE_KEY_TYPE=RESTRICTED_TEST' }
  else { Write-Safe 'STRIPE_KEY_TYPE=SECRET_TEST' }

  try {
    $env:STRIPE_SECRET_KEY = $env:DQ_IT_STRIPE_SECRET_KEY
    if (-not [string]::IsNullOrWhiteSpace($env:DQ_IT_STRIPE_WEBHOOK_SECRET)) {
      $env:STRIPE_WEBHOOK_SECRET = $env:DQ_IT_STRIPE_WEBHOOK_SECRET
    }
    node .\tools\fase6-3-7e9-stripe-credentials.mjs check
    if ($LASTEXITCODE -ne 0) { throw 'credentials_check_failed' }
    Write-Safe 'E9_AUTOMATE_CREDENTIALS_CHECK=DONE'
    Write-Safe 'E9_PERMISSION_REQUIRED_NEXT=Test_Clocks_Read_Write'
  } finally {
    Remove-Item Env:STRIPE_SECRET_KEY -ErrorAction SilentlyContinue
    Remove-Item Env:STRIPE_WEBHOOK_SECRET -ErrorAction SilentlyContinue
    Clear-TemporaryAuth
  }
  exit 0
}

if ($Mode -eq 'deploy-prepare') {
  Write-Safe 'E9_MODE=deploy-prepare'
  Write-Safe "AUTHORIZED_SHA_IT01=$AuthorizedShaIt01"
  Write-Safe "AUTHORIZED_SHA_IT02=$AuthorizedShaIt02"
  Write-Safe "PINNED_PG_USER=$PinnedPgUser"
  Write-Safe 'E9_SCOPE=IT_ONLY'
  Write-Safe 'E9_MIGRATE_REPEAT=0'
  Write-Safe 'E9_BACKUP_REPEAT=0'
  Write-Safe 'E9_WEBHOOK_STAYS_DISABLED=1'
  Write-Safe 'E9_IT02_STRIPE_ENV=forbidden'
  Write-Safe 'E9_DEPLOYS_MIN=2'
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e9-7-grouped-deploy.ps1 -Prepare
  if ($LASTEXITCODE -ne 0) { throw 'deploy_prepare_failed' }
  Write-Safe 'E9_AUTOMATE_DEPLOY_PREPARE=DONE'
  Write-Safe 'E9_NEXT=deploy-execute con DRINKQUEST_IT_E9_DEPLOY_AUTHORIZED=1'
  exit 0
}

if ($Mode -eq 'deploy-execute') {
  Write-Safe 'E9_MODE=deploy-execute'
  Write-Safe 'E9_SCOPE=IT_ONLY'
  Write-Safe 'E9_PROD_UNTOUCHED=1'
  Write-Safe 'HISTORICAL_LEGEND_SUBS_PRESERVED=1'
  Write-Safe "AUTHORIZED_SHA_IT01=$AuthorizedShaIt01"
  Write-Safe "AUTHORIZED_SHA_IT02=$AuthorizedShaIt02"
  Write-Safe "PINNED_PG_USER=$PinnedPgUser"
  Write-Safe 'E9_WEBHOOK_PAUSE_BEFORE_ENABLE=1'
  Write-Safe 'E9_REVOKE_LEGACY_PG=BLOCKED_until_session_evidence'
  if ([string]$env:DRINKQUEST_IT_E9_DEPLOY_AUTHORIZED -ne '1') {
    Clear-TemporaryAuth
    throw 'deploy_execute_not_authorized'
  }
  if ([string]::IsNullOrWhiteSpace($env:RENDER_API_KEY)) {
    Clear-TemporaryAuth
    throw 'RENDER_API_KEY ausente'
  }
  try {
    powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e9-7-grouped-deploy.ps1 -Execute
    if ($LASTEXITCODE -ne 0) { throw 'deploy_execute_failed' }
    Write-Safe 'E9_AUTOMATE_DEPLOY_EXECUTE=DONE'
    Write-Safe 'E9_NEXT_STRIPE=credentials-check then execute (AUTHORIZED+EXECUTE+MUTATE)'
  } finally {
    Remove-Item Env:DRINKQUEST_IT_E9_DEPLOY_AUTHORIZED -ErrorAction SilentlyContinue
    Write-Safe 'E9_DEPLOY_AUTH_CLEARED=1'
  }
  exit 0
}

if ($Mode -eq 'deploy-resume') {
  Write-Safe 'E9_MODE=deploy-resume'
  Write-Safe 'E9_SCOPE=IT_ONLY'
  Write-Safe 'E9_PROD_UNTOUCHED=1'
  Write-Safe 'E9_NO_ENV_REWRITE=1'
  Write-Safe 'E9_NO_AUTO_RETRY_IF_OUTCOME_UNKNOWN=1'
  Write-Safe "AUTHORIZED_SHA_IT01=$AuthorizedShaIt01"
  Write-Safe "AUTHORIZED_SHA_IT02=$AuthorizedShaIt02"
  Write-Safe "PINNED_PG_USER=$PinnedPgUser"
  Write-Safe 'E9_WEBHOOK_STAYS_DISABLED=1'
  Write-Safe 'E9_REVOKE_LEGACY_PG=BLOCKED_until_session_evidence'
  Write-Safe 'E9_STRIPE_EXECUTE=NO_GO'
  if ([string]$env:DRINKQUEST_IT_E9_DEPLOY_AUTHORIZED -ne '1') {
    Clear-TemporaryAuth
    throw 'deploy_resume_not_authorized'
  }
  if ([string]::IsNullOrWhiteSpace($env:RENDER_API_KEY)) {
    Clear-TemporaryAuth
    throw 'RENDER_API_KEY ausente'
  }
  try {
    powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e9-7-grouped-deploy.ps1 -Resume -SkipWebhookPause
    if ($LASTEXITCODE -ne 0) { throw 'deploy_resume_failed' }
    Write-Safe 'E9_AUTOMATE_DEPLOY_RESUME=DONE'
  } finally {
    Remove-Item Env:DRINKQUEST_IT_E9_DEPLOY_AUTHORIZED -ErrorAction SilentlyContinue
    Write-Safe 'E9_DEPLOY_AUTH_CLEARED=1'
  }
  exit 0
}

if ($Mode -eq 'pg-session-prepare') {
  Write-Safe 'E9_MODE=pg-session-prepare'
  Write-Safe "PINNED_PG_USER=$PinnedPgUser"
  Write-Safe 'E9_LEGACY_USER=drinkquest_test'
  Write-Safe 'E9_READ_ONLY=1'
  Write-Safe 'E9_GO_REVOKE_DEFAULT=0'
  Write-Safe 'E9_INSUFFICIENT_VISIBILITY_NEQ_ZERO=1'
  node .\tools\fase6-3-7e9-8-pg-session-check.mjs offline
  if ($LASTEXITCODE -ne 0) { throw 'pg_session_prepare_failed' }
  Write-Safe 'E9_AUTOMATE_PG_SESSION_PREPARE=DONE'
  exit 0
}

if ($Mode -eq 'pg-session-check') {
  Write-Safe 'E9_MODE=pg-session-check'
  Write-Safe 'E9_MUTATIONS=0'
  Write-Safe 'E9_SCOPE=IT_POSTGRES_RO'
  if ([string]$env:DRINKQUEST_IT_PG_SESSION_CHECK_AUTHORIZED -ne '1') {
    Clear-TemporaryAuth
    throw 'pg_session_check_not_authorized'
  }
  if ([string]$env:DRINKQUEST_IT_WRITE_AUTHORIZED -eq '1') {
    Clear-TemporaryAuth
    throw 'pg_session_check_must_not_enable_write'
  }
  if ([string]::IsNullOrWhiteSpace($env:DRINKQUEST_TEST_DATABASE_URL)) {
    Clear-TemporaryAuth
    throw 'DRINKQUEST_TEST_DATABASE_URL ausente (v2; no imprimir)'
  }
  try {
    node .\tools\fase6-3-7e9-8-pg-session-check.mjs check
    $code = $LASTEXITCODE
    if ($code -eq 0) {
      Write-Safe 'E9_AUTOMATE_PG_SESSION_CHECK=DONE'
      Write-Safe 'HINT_GO_REVOKE=si GO_REVOKE=1 entonces export DRINKQUEST_IT_PG_GO_REVOKE=1 antes de revoke'
    } elseif ($code -eq 2) {
      Write-Safe 'E9_AUTOMATE_PG_SESSION_CHECK=DONE_NO_GO_REVOKE'
      Write-Safe 'HINT=NO_GO_INSUFFICIENT_VISIBILITY_or_legacy_sessions - no revocar'
    } else {
      throw 'pg_session_check_failed'
    }
  } finally {
    Remove-Item Env:DRINKQUEST_IT_PG_SESSION_CHECK_AUTHORIZED -ErrorAction SilentlyContinue
    Remove-Item Env:DRINKQUEST_TEST_DATABASE_URL -ErrorAction SilentlyContinue
  }
  exit 0
}

if ($Mode -eq 'pg-revoke-prepare') {
  Write-Safe 'E9_MODE=pg-revoke-prepare'
  Write-Safe 'E9_REVOKE_EXECUTE=0'
  Write-Safe 'E9_MECHANISM=Render_API_DELETE_credentials'
  Write-Safe 'E9_SQL_DROP_USER=FORBIDDEN'
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e9-8-pg-revoke.ps1 -Prepare
  if ($LASTEXITCODE -ne 0) { throw 'pg_revoke_prepare_failed' }
  Write-Safe 'E9_AUTOMATE_PG_REVOKE_PREPARE=DONE'
  Write-Safe 'E9_NEXT=solo tras GO_REVOKE=1: OpenIp32 si hace falta -> session-check -> RevokeCredential -> CloseIpAllowList'
  exit 0
}

if ($Mode -eq 'stripe-final-prepare') {
  Write-Safe 'E9_MODE=stripe-final-prepare'
  Write-Safe 'E9_STRIPE_EXECUTE=0'
  Write-Safe "AUTHORIZED_SHA_IT01=$AuthorizedShaIt01"
  Write-Safe "AUTHORIZED_SHA_IT02=$AuthorizedShaIt02"
  Write-Safe 'E9_WEBHOOK_PAUSE=1'
  Write-Safe 'E9_PG_REVOKE_MUST_PRECEDE_FINAL=1'
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e9-8-stripe-final.ps1 -Prepare
  if ($LASTEXITCODE -ne 0) { throw 'stripe_final_prepare_failed' }
  Write-Safe 'E9_AUTOMATE_STRIPE_FINAL_PREPARE=DONE'
  exit 0
}

if ($Mode -eq 'schedule-diag-prepare') {
  Write-Safe 'E9_MODE=schedule-diag-prepare'
  Write-Safe 'E9_MUTATIONS=0'
  Write-Safe 'E9_RUN_ID_DEFAULT=e42a2aec'
  Write-Safe 'E9_HISTORICAL_LEGEND_PROTECTED=1'
  node .\tools\fase6-3-7e9-9-schedule-recovery.mjs offline
  if ($LASTEXITCODE -ne 0) { throw 'schedule_diag_prepare_failed' }
  Write-Safe 'E9_AUTOMATE_SCHEDULE_DIAG_PREPARE=DONE'
  Write-Safe 'E9_NEXT_DIAG=set DRINKQUEST_IT_STRIPE_E9_SCHEDULE_DIAG_AUTHORIZED=1 + RESUME_RUN_ID + secret; node ... diag'
  exit 0
}

if ($Mode -eq 'schedule-recover-prepare') {
  Write-Safe 'E9_MODE=schedule-recover-prepare'
  Write-Safe 'E9_CLEANUP_EXECUTE=0'
  Write-Safe 'E9_RUN_ID_DEFAULT=e42a2aec'
  if (-not $env:DRINKQUEST_IT_STRIPE_E9_RESUME_RUN_ID) {
    $env:DRINKQUEST_IT_STRIPE_E9_RESUME_RUN_ID = 'e42a2aec'
  }
  node .\tools\fase6-3-7e9-9-schedule-recovery.mjs cleanup-prepare
  if ($LASTEXITCODE -ne 0) { throw 'schedule_recover_prepare_failed' }
  Write-Safe 'E9_AUTOMATE_SCHEDULE_RECOVER_PREPARE=DONE'
  Write-Safe 'E9_NEXT_CLEANUP=restore-resume with CLEANUP=1 + AUTHORIZED+EXECUTE+MUTATE (fixtures only)'
  Write-Safe 'E9_NEXT_RETEST=stripe-final after IT-01 deploy of backend schedule-cancel fix'
  exit 0
}

if ($Mode -eq 'residual-pm-prepare') {
  Write-Safe 'E9_MODE=residual-pm-prepare'
  Write-Safe 'E9_RUN_ID=e42a2aec'
  Write-Safe 'E9_PM_ID=pm_1UnQ343bZf7cqrTsoP8TldTW'
  Write-Safe 'E9_MUTATIONS=0'
  Write-Safe 'E9_CLASS=ATTACHED_TO_CUSTOMER_NEEDS_DETACH_AUTH'
  Write-Safe 'E9_MANIFEST_HYPOTHESIS=RESIDUAL_NON_OPERATIVE_MANIFEST_STALE_NOT_CERTIFIED'
  node .\tools\fase6-3-7e9-9-1-residual-and-preflight.mjs offline
  if ($LASTEXITCODE -ne 0) { throw 'residual_pm_prepare_failed' }
  Write-Safe 'E9_AUTOMATE_RESIDUAL_PM_PREPARE=DONE'
  Write-Safe 'E9_NEXT=residual-pm-detach-prepare then owner pm-diag/pm-detach'
  exit 0
}

if ($Mode -eq 'residual-pm-detach-prepare') {
  Write-Safe 'E9_MODE=residual-pm-detach-prepare'
  Write-Safe 'E9_RUN_ID=e42a2aec'
  Write-Safe 'E9_PM_ID=pm_1UnQ343bZf7cqrTsoP8TldTW'
  Write-Safe 'E9_CUSTOMER_TAIL=6pQ4HAi8'
  Write-Safe 'E9_MUTATIONS=0'
  Write-Safe 'E9_MIN_PERMISSION=PaymentMethods:Write'
  Write-Safe 'E9_READ_PERMISSIONS=PaymentMethods:Read,Customers:Read,Subscriptions:Read'
  Write-Safe 'E9_NO_NEW_KEY=1'
  Write-Safe 'E9_NO_AUTO_EXPAND=1'
  node .\tools\fase6-3-7e9-9-1-residual-and-preflight.mjs offline
  if ($LASTEXITCODE -ne 0) { throw 'residual_pm_detach_offline_failed' }
  node .\tools\fase6-3-7e9-9-1-residual-and-preflight.mjs pm-detach-prepare
  if ($LASTEXITCODE -ne 0) { throw 'residual_pm_detach_prepare_failed' }
  Write-Safe 'E9_AUTOMATE_RESIDUAL_PM_DETACH_PREPARE=DONE'
  Write-Safe 'E9_NEXT_OWNER=verify PaymentMethods:Write temporarily -> residual-pm-detach-execute -> revoke Write'
  exit 0
}

if ($Mode -eq 'residual-pm-detach-execute') {
  Write-Safe 'E9_MODE=residual-pm-detach-execute'
  Write-Safe 'E9_RUN_ID=e42a2aec'
  Write-Safe 'E9_PM_ID=pm_1UnQ343bZf7cqrTsoP8TldTW'
  Write-Safe 'E9_SCOPE=SINGLE_PAYMENT_METHOD_ONLY'
  if (
    [string]$env:DRINKQUEST_IT_STRIPE_E9_PM_DETACH_AUTHORIZED -ne '1' -or
    [string]$env:DRINKQUEST_IT_STRIPE_E9_PM_DETACH_EXECUTE -ne '1' -or
    [string]$env:DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED -ne '1' -or
    [string]$env:DRINKQUEST_IT_STRIPE_E9_PM_DETACH_ONLY_ID -ne 'pm_1UnQ343bZf7cqrTsoP8TldTW'
  ) {
    Clear-TemporaryAuth
    throw 'pm_detach_execute_not_authorized_in_this_window'
  }
  if ([string]$env:DRINKQUEST_IT_STRIPE_E9_CLEANUP -eq '1') {
    Clear-TemporaryAuth
    throw 'pm_detach_execute_refuses_broad_cleanup'
  }
  $key = [string]$env:DQ_IT_STRIPE_SECRET_KEY
  if ([string]::IsNullOrWhiteSpace($key)) {
    Clear-TemporaryAuth
    throw 'DQ_IT_STRIPE_SECRET_KEY ausente for pm_detach_execute'
  }
  if ($key -like 'sk_live_*' -or $key -like 'rk_live_*') {
    Clear-TemporaryAuth
    throw 'stripe_live_key_blocked'
  }
  $env:DRINKQUEST_IT_STRIPE_E9_RESUME_RUN_ID = 'e42a2aec'
  try {
    # 1) Diag RO (sin flags de mutacion activos durante el paso RO)
    $savedMut = $env:DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED
    $savedDet = $env:DRINKQUEST_IT_STRIPE_E9_PM_DETACH_AUTHORIZED
    Remove-Item Env:DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED,Env:DRINKQUEST_IT_STRIPE_E9_PM_DETACH_AUTHORIZED -ErrorAction SilentlyContinue
    $env:DRINKQUEST_IT_STRIPE_E9_PM_DIAG_AUTHORIZED = '1'
    node .\tools\fase6-3-7e9-9-1-residual-and-preflight.mjs pm-diag
    if ($LASTEXITCODE -ne 0) { throw 'pm_diag_pre_detach_failed' }
    Remove-Item Env:DRINKQUEST_IT_STRIPE_E9_PM_DIAG_AUTHORIZED -ErrorAction SilentlyContinue

    # 2) Detach selectivo + verificacion post-detach obligatoria
    $env:DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED = $savedMut
    $env:DRINKQUEST_IT_STRIPE_E9_PM_DETACH_AUTHORIZED = $savedDet
    node .\tools\fase6-3-7e9-9-1-residual-and-preflight.mjs pm-detach
    if ($LASTEXITCODE -ne 0) { throw 'pm_detach_or_verify_failed' }

    # 3) Reconciliar manifiesto solo si paso 2 escribio evidencia verificada
    $env:DRINKQUEST_IT_STRIPE_E9_MANIFEST_RECONCILE_AUTHORIZED = '1'
    node .\tools\fase6-3-7e9-9-1-residual-and-preflight.mjs manifest-reconcile-pm
    if ($LASTEXITCODE -ne 0) { throw 'manifest_reconcile_pm_failed' }
    Write-Safe 'E9_AUTOMATE_RESIDUAL_PM_DETACH_EXECUTE=DONE'
    Write-Safe 'E9_REMINDER=revoke temporary PaymentMethods:Write in Stripe Dashboard if granted'
  } finally {
    Clear-TemporaryAuth
  }
  exit 0
}

if ($Mode -eq 'restore-verify-prepare') {
  Write-Safe 'E9_MODE=restore-verify-prepare'
  Write-Safe 'E9_MUTATIONS=0'
  node .\tools\fase6-3-7e9-9-1-residual-and-preflight.mjs restore-verify-prepare
  if ($LASTEXITCODE -ne 0) { throw 'restore_verify_prepare_failed' }
  Write-Safe 'E9_AUTOMATE_RESTORE_VERIFY_PREPARE=DONE'
  exit 0
}

if ($Mode -eq 'publication-preflight') {
  Write-Safe 'E9_MODE=publication-preflight'
  Write-Safe 'E9_COMMIT=0 E9_PUSH=0 E9_DEPLOY=0'
  node .\tools\fase6-3-7e9-9-1-residual-and-preflight.mjs offline
  if ($LASTEXITCODE -ne 0) { throw 'publication_offline_failed' }
  node .\tools\fase6-3-7e9-stripe-live-runner.mjs offline
  if ($LASTEXITCODE -ne 0) { throw 'live_runner_offline_failed' }
  node .\tools\fase6-3-7e9-9-1-residual-and-preflight.mjs commit-list
  if ($LASTEXITCODE -ne 0) { throw 'commit_list_failed' }
  Write-Safe 'E9_AUTOMATE_PUBLICATION_PREFLIGHT=DONE'
  Write-Safe 'E9_NEXT=owner runs Jest/tsc/prisma/build then selective commit'
  exit 0
}

if ($Mode -eq 'e9-10-prepare') {
  Write-Safe 'E9_MODE=e9-10-prepare'
  Write-Safe 'E9_MUTATIONS=0 E9_DEPLOY=0 E9_STRIPE_LIVE=0'
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e9-10-it01-deploy-and-run.ps1 -Mode offline
  if ($LASTEXITCODE -ne 0) { throw 'e9_10_ops_offline_failed' }
  Write-Safe 'E9_AUTOMATE_E9_10_PREPARE=DONE'
  exit 0
}

if ($Mode -eq 'execute') {
  Write-Safe 'E9_MODE=execute'
  Write-Safe 'E9_SCOPE=IT_SANDBOX_ONLY'
  Write-Safe 'HISTORICAL_LEGEND_SUBS_PRESERVED=1'
  Write-Safe 'HISTORICAL_CUSTOMERS_PRESERVED=1'
  Write-Safe 'TEST_CLOCKS_IN_RUNNER=1'
  Write-CommercialDecisions
  if (
    [string]$env:DRINKQUEST_IT_STRIPE_E9_AUTHORIZED -ne '1' -or
    [string]$env:DRINKQUEST_IT_STRIPE_E9_EXECUTE -ne '1' -or
    [string]$env:DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED -ne '1'
  ) {
    Write-Safe 'E9_EXECUTE_REAL=0'
    Clear-TemporaryAuth
    throw 'execute_not_authorized_in_this_window'
  }
  $secretPresent = -not [string]::IsNullOrWhiteSpace($env:DQ_IT_STRIPE_SECRET_KEY)
  if (-not $secretPresent) { throw 'DQ_IT_STRIPE_SECRET_KEY ausente for execute' }
  $key = [string]$env:DQ_IT_STRIPE_SECRET_KEY
  if ($key -like 'sk_live_*' -or $key -like 'rk_live_*') { throw 'stripe_live_key_blocked' }
  Write-Safe 'E9_PRECHECK=live_runner_gates'
  Write-Safe 'E9_REQUIRE_PROD_WEBHOOK_DISABLED=1'
  Write-Safe 'E9_REQUIRE_E9_WEBHOOK_ENABLED_DURING_RUN_ONLY=1'
  Write-Safe 'E9_REQUIRE_NO_OTHER_ACTIVE_DQ_DESTINATIONS=1'
  Write-Safe 'E9_DEPLOY_MIN=2'
  Write-Safe 'E9_DEPLOY_SCOPE=IT01_only'
  try {
    $env:STRIPE_SECRET_KEY = $env:DQ_IT_STRIPE_SECRET_KEY
    if ([string]::IsNullOrWhiteSpace($env:DRINKQUEST_IT_STRIPE_E9_CLEANUP)) {
      $env:DRINKQUEST_IT_STRIPE_E9_CLEANUP = '1'
    }
    node .\tools\fase6-3-7e9-stripe-live-runner.mjs live
    if ($LASTEXITCODE -ne 0) { throw 'e9_live_runner_blocked_or_failed' }
    Write-Safe 'E9_AUTOMATE_EXECUTE=DONE'
  } finally {
    Remove-Item Env:STRIPE_SECRET_KEY -ErrorAction SilentlyContinue
    Clear-TemporaryAuth
  }
  exit 0
}

if ($Mode -eq 'restore-resume') {
  Write-Safe 'E9_MODE=restore-resume'
  Write-Safe 'E9_CLOSURE=pending_events_review,disable_e9_webhook,keep_or_restore_prior_webhook_state,no_replay_to_prod'
  Write-Safe 'HISTORICAL_LEGEND_SUBS_PRESERVED=1'
  Write-Safe 'PG_USER_RESTORE_FORBIDDEN=drinkquest_test'
  Write-Safe 'PG_USER_KEEP=drinkquest_test_v2'
  Write-Safe 'PINNED_PG_USER=drinkquest_test_v2'
  if ([string]$env:DRINKQUEST_IT_STRIPE_E9_RESTORE -ne '1') {
    Clear-TemporaryAuth
    throw 'restore_not_authorized_in_this_window'
  }
  Write-Safe 'E9_RESTORE_STEPS=1_list_pending_webhook_events,2_disable_e9_webhook,3_confirm_prod_webhook_not_enabled_for_e9_replay,4_clear_temp_stripe_env_keep_pg_v2,5_health_it01_it02'
  Write-Safe 'E9_NO_EVENT_REPLAY_TO_PRODUCTION=1'
  Write-Safe 'E9_NEVER_RESTORE_COMPROMISED_PG_USER=1'
  try {
    if (-not [string]::IsNullOrWhiteSpace($env:DRINKQUEST_IT_STRIPE_E9_RESUME_RUN_ID)) {
      if (-not [string]::IsNullOrWhiteSpace($env:DQ_IT_STRIPE_SECRET_KEY)) {
        $env:STRIPE_SECRET_KEY = $env:DQ_IT_STRIPE_SECRET_KEY
      }
      node .\tools\fase6-3-7e9-stripe-live-runner.mjs restore-resume
      if ($LASTEXITCODE -ne 0) { throw 'restore_resume_runner_failed' }
    } else {
      Write-Safe 'E9_RESTORE_AUTOMATION=manual_dashboard_assist_without_run_id'
    }
    Write-Safe 'E9_AUTOMATE_RESTORE_RESUME=DONE'
  } finally {
    Remove-Item Env:STRIPE_SECRET_KEY -ErrorAction SilentlyContinue
    Clear-TemporaryAuth
  }
  exit 0
}

throw 'e9_mode_rejected'
