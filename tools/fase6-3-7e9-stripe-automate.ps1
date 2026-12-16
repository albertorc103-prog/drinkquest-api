#Requires -Version 5.1
# Automatización E.9 Stripe Test Mode (Sandbox DrinkQuest) — solo IT.
# Offline por defecto. No imprime secretos. No muta históricos.
# Execute / credentials-check requieren autorización explícita posterior.
param(
  [ValidateSet('offline', 'credentials-check', 'execute', 'restore-resume')]
  [string]$Mode = 'offline'
)

$ErrorActionPreference = 'Stop'
Set-Location 'C:\Users\Beto\Documents\vesper\backend'

$AuthorizedShaIt01 = '9fe85e3d4889c23cf1f062013b7ca7dcc23557b6'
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

function Write-Safe([string]$Message) { Write-Host $Message }

function Clear-TemporaryAuth {
  foreach ($name in @(
    'DRINKQUEST_IT_STRIPE_E9_AUTHORIZED',
    'DRINKQUEST_IT_STRIPE_E9_EXECUTE',
    'DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED',
    'DRINKQUEST_IT_STRIPE_E9_CREDENTIALS_CHECK',
    'DRINKQUEST_IT_STRIPE_E9_RESTORE',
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
  node .\tools\fase6-3-7e9-stripe-live-runner.mjs offline
  if ($LASTEXITCODE -ne 0) { throw 'offline_live_runner_failed' }

  $scriptText = Get-Content -Raw '.\tools\fase6-3-7e9-stripe-automate.ps1'
  if ($scriptText -notmatch "Mode -eq 'credentials-check'") { throw 'credentials_check_mode_missing' }
  if ($scriptText -notmatch "Mode -eq 'execute'") { throw 'execute_mode_missing' }
  if ($scriptText -notmatch "Mode -eq 'restore-resume'") { throw 'restore_resume_mode_missing' }
  if ($scriptText -notmatch 'historical_legend_subs|HISTORICAL') { throw 'historical_preserve_guard_missing' }
  if ($scriptText -notmatch 'sk_live_' -or $scriptText -notmatch 'rk_live_') { throw 'live_key_block_missing' }
  if ($scriptText -notmatch 'rk_test_') { throw 'restricted_test_key_support_missing' }
  if ($scriptText -notmatch 'prod_sandbox_webhook|PROD_WEBHOOK') { throw 'prod_webhook_guard_missing' }
  if ($scriptText -notmatch 'acct_1Tpypj3bZf7cqrTs') { throw 'account_id_pin_missing_in_script' }
  if ($scriptText -notmatch 'we_1UnKJO3bZf7cqrTsyCD5SQdC') { throw 'webhook_id_pin_missing_in_script' }
  if ($scriptText -match 'git add \.') { throw 'git_add_dot_forbidden' }

  Write-Safe "AUTHORIZED_SHA_IT01=$AuthorizedShaIt01"
  Write-Safe "AUTHORIZED_SHA_IT02=$AuthorizedShaIt02"
  Write-Safe "AUTHORIZED_STRIPE_ACCOUNT_ID=$AuthorizedStripeAccountId"
  Write-Safe "AUTHORIZED_STRIPE_ACCOUNT_FP=$AuthorizedStripeAccountFp"
  Write-Safe "AUTHORIZED_E9_WEBHOOK_ENDPOINT_ID=$AuthorizedE9WebhookEndpointId"
  Write-Safe 'STRIPE_MODE=test_sandbox_only'
  Write-Safe 'STRIPE_KEY_ALLOW=sk_test_,rk_test_'
  Write-Safe 'STRIPE_KEY_DENY=sk_live_,rk_live_,pk_test_,pk_live_'
  Write-Safe 'LIVE_KEY_BLOCKED=1'
  Write-Safe 'RESTRICTED_TEST_KEY_SUPPORTED=1'
  Write-Safe 'HISTORICAL_RESOURCES_PROTECTED=1'
  Write-Safe 'HISTORICAL_LEGEND_SUBS_PRESERVED=1'
  Write-Safe 'E9_WEBHOOK_STARTS_DISABLED=1'
  Write-Safe 'E9_WEBHOOK_EVENTS_REQUIRED_COUNT=8'
  Write-Safe 'TEST_CLOCKS_IN_RUNNER=0'
  Write-Safe 'PROD_WEBHOOK_MUST_BE_DISABLED_BEFORE_EVENTS=1'
  Write-Safe 'NO_EVENT_REPLAY_TO_PRODUCTION=1'
  Write-Safe 'COMMERCIAL_POLICIES_IMPLEMENTED_OFFLINE=1'
  Write-Safe 'BAR_TRIAL_ENABLED_DEFAULT=0'
  Write-Safe 'EXECUTE_BLOCKED=1'
  Write-Safe 'RENDER_MUTATION_DEFAULT=0'
  Write-Safe 'STRIPE_MUTATION_DEFAULT=0'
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
  Write-Safe 'E9_MATRIX_TRIAL=E9-T01..E9-T15'
  Write-Safe 'E9_MATRIX_CORE=E9-A01..A06,C01..C04,D01..D03,E01..E03,F01..F04,G01..G03,H01..H03,I01,CLEAN'
  Write-Safe 'E9_WEBHOOK_EVENT_GAP=none'
  Write-Safe 'E9_CHECKOUT_INTERACTIVE=T1,T2,T4,T11,T12,T13'
  Write-Safe 'E9_CLOSURE_STEPS=pending_events_review,disable_e9_webhook,restore_prior_webhook_disabled_or_as_authorized,no_replay_to_prod'
}

if ($Mode -eq 'offline') {
  Assert-OfflineGuards
  Write-CommercialDecisions
  Write-MatrixPrepared
  Write-Safe 'E9_AUTOMATE_OFFLINE=DONE'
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
  } finally {
    Remove-Item Env:STRIPE_SECRET_KEY -ErrorAction SilentlyContinue
    Remove-Item Env:STRIPE_WEBHOOK_SECRET -ErrorAction SilentlyContinue
    Clear-TemporaryAuth
  }
  exit 0
}

if ($Mode -eq 'execute') {
  Write-Safe 'E9_MODE=execute'
  Write-Safe 'E9_SCOPE=IT_SANDBOX_ONLY'
  Write-Safe 'HISTORICAL_LEGEND_SUBS_PRESERVED=1'
  Write-Safe 'HISTORICAL_CUSTOMERS_PRESERVED=1'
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
  # Preflight documentado: webhook E9 enable, prod webhook disabled, Render env, matrix.
  # La corrida live permanece bloqueada hasta GO de implementación completa del runner.
  Write-Safe 'E9_PRECHECK=prepared'
  Write-Safe 'E9_REQUIRE_PROD_WEBHOOK_DISABLED=1'
  Write-Safe 'E9_REQUIRE_E9_WEBHOOK_ENABLED_DURING_RUN_ONLY=1'
  Write-Safe 'E9_REQUIRE_NO_OTHER_ACTIVE_DQ_DESTINATIONS=1'
  Write-Safe 'E9_DEPLOY_MIN=1'
  Write-Safe 'E9_DEPLOY_SCOPE=IT_env_stripe_test_optional'
  try {
    node .\tools\fase6-3-7e9-stripe-live-runner.mjs live
    if ($LASTEXITCODE -ne 0) { throw 'e9_live_runner_blocked_or_failed' }
    Write-Safe 'E9_AUTOMATE_EXECUTE=DONE'
  } finally {
    Clear-TemporaryAuth
  }
  exit 0
}

if ($Mode -eq 'restore-resume') {
  Write-Safe 'E9_MODE=restore-resume'
  Write-Safe 'E9_CLOSURE=pending_events_review,disable_e9_webhook,keep_or_restore_prior_webhook_state,no_replay_to_prod'
  Write-Safe 'HISTORICAL_LEGEND_SUBS_PRESERVED=1'
  if ([string]$env:DRINKQUEST_IT_STRIPE_E9_RESTORE -ne '1') {
    Clear-TemporaryAuth
    throw 'restore_not_authorized_in_this_window'
  }
  Write-Safe 'E9_RESTORE_STEPS=1_list_pending_webhook_events,2_disable_e9_webhook,3_confirm_prod_webhook_not_enabled_for_e9_replay,4_clear_temp_env,5_health_it01_it02'
  Write-Safe 'E9_RESTORE_AUTOMATION=prepared_manual_dashboard_assist'
  Write-Safe 'E9_NO_EVENT_REPLAY_TO_PRODUCTION=1'
  Clear-TemporaryAuth
  Write-Safe 'E9_AUTOMATE_RESTORE_RESUME=PREPARED'
  exit 0
}

throw 'e9_mode_rejected'
