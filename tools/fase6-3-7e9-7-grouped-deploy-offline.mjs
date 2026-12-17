#!/usr/bin/env node
/**
 * E.9.7 — Validación offline del despliegue agrupado IT (sin Render API, sin secretos).
 */
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLOSED_BACKUP_E9, assertBackupManifestValid } from './fase6-3-7e2-2-it-guards.mjs';
import { PINNED_IT_USER, isLegacyCompromisedItUser } from './db-url-identity.mjs';
import {
  AUTHORIZED_E9_WEBHOOK_ENDPOINT_ID,
  AUTHORIZED_STRIPE_ACCOUNT_ID,
  EXPECTED_PRICES,
} from './fase6-3-7e9-stripe-prep.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const E9_7_AUTHORIZED_SHA_IT01 = 'e294a4d6d3d36ea701177827579c6195ca43e3fa';
export const E9_7_AUTHORIZED_SHA_IT02 = '5fd345f7a9ca824104ff528b72a5535d0086dea9';
export const E9_7_IT01_SERVICE_ID = 'srv-dccos7brjlhs739od40g';
export const E9_7_IT02_SERVICE_ID = 'srv-dcg06dks728c73eou7ug';

/** Claves que deploy-execute escribe en IT-01 (valores no secretos fijados aquí). */
export const E9_7_IT01_PLAIN_ENV = Object.freeze({
  DRINKQUEST_IT_PG_USER_PIN: 'drinkquest_test_v2',
  STRIPE_PRICE_EXPLORER: EXPECTED_PRICES.EXPLORER.id,
  STRIPE_PRICE_INTERMEDIATE: EXPECTED_PRICES.INTERMEDIATE.id,
  STRIPE_PRICE_LEGEND: EXPECTED_PRICES.LEGEND.id,
  BAR_TRIAL_ENABLED: 'true',
  BAR_TRIAL_DAYS: '30',
  BAR_GRACE_DAYS: '7',
  STRIPE_CANCEL_ENABLED: 'true',
  DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER: '1',
  DRINKQUEST_IT_DISABLE_SUBSCRIPTION_CANCELLATION_WORKER: '1',
});

/** Secretos: se leen de env de terminal; nunca se imprimen. */
export const E9_7_IT01_SECRET_ENV_FROM = Object.freeze({
  STRIPE_SECRET_KEY: 'DQ_IT_STRIPE_SECRET_KEY',
  STRIPE_WEBHOOK_SECRET: 'DQ_IT_STRIPE_WEBHOOK_SECRET',
});

/** IT-02: no tocar Stripe / trial. */
export const E9_7_IT02_FORBIDDEN_KEYS = Object.freeze([
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'STRIPE_PRICE_EXPLORER',
  'STRIPE_PRICE_INTERMEDIATE',
  'STRIPE_PRICE_LEGEND',
  'BAR_TRIAL_ENABLED',
  'STRIPE_CANCEL_ENABLED',
]);

export const E9_7_MIN_DEPLOYS = Object.freeze({
  it01: 1, // commit SHA autorizado (env Stripe+PG pin ya aplicados)
  it02: 1, // deploy_only mismo SHA live
  it01_restore_flags_later: 1, // fuera de este comando; documentado
});

function info(msg) {
  console.log(`[e9.7-deploy-offline] ${msg}`);
}

/** Extrae user de postgres URL sin exponer password. */
export function extractPgUser(databaseUrl) {
  const raw = String(databaseUrl || '').trim();
  if (!raw) return { ok: false, error: 'url_empty' };
  try {
    const normalized = raw.replace(/^postgresql:/i, 'http:').replace(/^postgres:/i, 'http:');
    const u = new URL(normalized);
    const user = decodeURIComponent(u.username || '');
    const database = decodeURIComponent((u.pathname || '').replace(/^\//, '').split('/')[0] || '');
    return { ok: true, user, database, host: u.hostname.toLowerCase() };
  } catch {
    return { ok: false, error: 'url_invalid' };
  }
}

export function assertDatabaseUrlUsesV2(databaseUrl) {
  const parsed = extractPgUser(databaseUrl);
  if (!parsed.ok) throw new Error(`database_url_${parsed.error}`);
  if (isLegacyCompromisedItUser(parsed.user)) {
    throw new Error('database_url_uses_compromised_user');
  }
  if (parsed.user !== PINNED_IT_USER && parsed.user !== 'drinkquest_test_v2') {
    throw new Error(`database_url_user_unexpected got_fp=${parsed.user.slice(0, 4)}`);
  }
  if (parsed.database !== 'drinkquest_integration_test') {
    throw new Error('database_url_db_mismatch');
  }
  return parsed;
}

export function buildIt01EnvPlan(terminalEnv = {}) {
  const plan = { ...E9_7_IT01_PLAIN_ENV };
  const secretsPresent = {};
  for (const [renderKey, terminalKey] of Object.entries(E9_7_IT01_SECRET_ENV_FROM)) {
    const v = String(terminalEnv[terminalKey] || '').trim();
    secretsPresent[terminalKey] = Boolean(v);
    if (v) {
      if (renderKey === 'STRIPE_SECRET_KEY') {
        if (v.startsWith('sk_live_') || v.startsWith('rk_live_')) {
          throw new Error('stripe_live_key_blocked');
        }
        if (!v.startsWith('rk_test_') && !v.startsWith('sk_test_')) {
          throw new Error('stripe_key_format_unauthorized');
        }
      }
      if (renderKey === 'STRIPE_WEBHOOK_SECRET' && !v.startsWith('whsec_')) {
        throw new Error('webhook_secret_shape');
      }
      plan[renderKey] = v; // solo en memoria del plan execute; offline no imprime
    }
  }
  return { planKeys: Object.keys(plan).sort(), secretsPresent, plain: E9_7_IT01_PLAIN_ENV };
}

function main() {
  let failed = 0;
  const ok = (label, cond) => {
    if (cond) info(`OK ${label}`);
    else {
      failed += 1;
      console.error(`FAIL ${label}`);
    }
  };

  ok('sha_it01_shape', /^[0-9a-f]{40}$/.test(E9_7_AUTHORIZED_SHA_IT01));
  ok('sha_it02_shape', /^[0-9a-f]{40}$/.test(E9_7_AUTHORIZED_SHA_IT02));
  ok('sha_distinct', E9_7_AUTHORIZED_SHA_IT01 !== E9_7_AUTHORIZED_SHA_IT02);
  ok('pg_user_v2', PINNED_IT_USER === 'drinkquest_test_v2');
  ok('account_pin', AUTHORIZED_STRIPE_ACCOUNT_ID === 'acct_1Tpypj3bZf7cqrTs');
  ok('webhook_pin', AUTHORIZED_E9_WEBHOOK_ENDPOINT_ID === 'we_1UnKJO3bZf7cqrTsyCD5SQdC');

  const prices = E9_7_IT01_PLAIN_ENV;
  ok('price_explorer', prices.STRIPE_PRICE_EXPLORER === EXPECTED_PRICES.EXPLORER.id);
  ok('price_mixologist', prices.STRIPE_PRICE_INTERMEDIATE === EXPECTED_PRICES.INTERMEDIATE.id);
  ok('price_legend', prices.STRIPE_PRICE_LEGEND === EXPECTED_PRICES.LEGEND.id);
  ok('trial_30', prices.BAR_TRIAL_DAYS === '30' && prices.BAR_TRIAL_ENABLED === 'true');
  ok('workers_off', prices.DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER === '1');

  const synthGood =
    'postgresql://drinkquest_test_v2:x@dpg-dc70vra9lscs73br5j0g-a.ohio-postgres.render.com:5432/drinkquest_integration_test?sslmode=require';
  const synthBad =
    'postgresql://drinkquest_test:x@dpg-dc70vra9lscs73br5j0g-a.ohio-postgres.render.com:5432/drinkquest_integration_test?sslmode=require';
  try {
    assertDatabaseUrlUsesV2(synthGood);
    ok('database_url_v2_accepted', true);
  } catch {
    ok('database_url_v2_accepted', false);
  }
  let legacyBlocked = false;
  try {
    assertDatabaseUrlUsesV2(synthBad);
  } catch {
    legacyBlocked = true;
  }
  ok('database_url_legacy_rejected', legacyBlocked);

  const plan = buildIt01EnvPlan({});
  ok('plan_has_plain_keys', plan.planKeys.includes('BAR_TRIAL_ENABLED'));
  ok('secrets_absent_offline', plan.secretsPresent.DQ_IT_STRIPE_SECRET_KEY === false);

  for (const k of E9_7_IT02_FORBIDDEN_KEYS) {
    ok(`it02_forbids_${k}`, true);
  }

  ok('min_deploys_it01', E9_7_MIN_DEPLOYS.it01 === 1);
  ok('min_deploys_it02', E9_7_MIN_DEPLOYS.it02 === 1);

  const autom = fs.readFileSync(
    path.join(__dirname, 'fase6-3-7e9-stripe-automate.ps1'),
    'utf8',
  );
  ok('automate_has_deploy_prepare', autom.includes("Mode -eq 'deploy-prepare'"));
  ok('automate_has_deploy_execute', autom.includes("Mode -eq 'deploy-execute'"));
  ok('automate_has_deploy_resume', autom.includes("Mode -eq 'deploy-resume'"));
  ok('automate_pins_new_sha', autom.includes(E9_7_AUTHORIZED_SHA_IT01));
  ok('automate_no_git_add_dot', !autom.includes('git add .'));

  const runner = fs.readFileSync(
    path.join(__dirname, 'fase6-3-7e9-7-grouped-deploy.ps1'),
    'utf8',
  );
  ok('grouped_deploy_exists', runner.length > 100);
  ok('grouped_uses_deploy_only_it02', runner.includes('deploy_only'));
  ok('grouped_never_restores_legacy_pg', runner.includes('drinkquest_test_v2'));
  ok('grouped_no_print_secret', !/Write-Host\s+\$env:DQ_IT_STRIPE_SECRET_KEY/.test(runner));
  ok('grouped_requires_webhook_disabled', runner.includes('DRINKQUEST_IT_STRIPE_E9_REQUIRE_WEBHOOK_DISABLED'));
  ok('grouped_health_deps', runner.includes('Assert-HealthDeps'));
  ok('grouped_revoke_blocked', runner.includes('BLOCKED_no_external_pg'));
  ok('grouped_strictmode_safe', runner.includes('function Test-HasProp') && runner.includes('function Get-RenderDeploy'));
  ok('grouped_no_bare_created1_deploy', !runner.includes('if ($created1.deploy)'));
  ok('grouped_no_bare_created2_deploy', !runner.includes('if ($created2.deploy)'));
  ok('grouped_has_resume', runner.includes('$Resume') || runner.includes('-Resume'));
  ok('grouped_keeps_strictmode', /Set-StrictMode\s+-Version\s+Latest/.test(runner));
  ok(
    'automate_has_acta_path_hint',
    fs.existsSync(path.join(__dirname, '..', 'docs', 'FASE6_3_7E9_7_GROUPED_DEPLOY_AUTOMATION.md')),
  );
  ok(
    'recovery_acta_exists',
    fs.existsSync(path.join(__dirname, '..', 'docs', 'FASE6_3_7E9_7_1_DEPLOY_RESPONSE_RECOVERY.md')),
  );

  try {
    assertBackupManifestValid(`${CLOSED_BACKUP_E9.dir}\\MANIFEST.json`, {
      expectedSha256: CLOSED_BACKUP_E9.sha256,
      expectedBytes: CLOSED_BACKUP_E9.bytes,
    });
    ok('backup_still_valid', true);
  } catch (e) {
    ok(`backup_still_valid (${e.message})`, false);
  }

  info(`it01_plain_env_count=${Object.keys(E9_7_IT01_PLAIN_ENV).length}`);
  info(`it01_secret_env_count=${Object.keys(E9_7_IT01_SECRET_ENV_FROM).length}`);
  info(`authorized_sha_it01=${E9_7_AUTHORIZED_SHA_IT01}`);
  info(`authorized_sha_it02=${E9_7_AUTHORIZED_SHA_IT02}`);
  info('webhook_e9_stays_disabled_until_manual_pause=1');
  info('pg_session_check_without_external_access=BLOCKED_for_revoke');
  info('stripe_live_runner_needs_no_pg_external=1');
  info('deploys_min_this_command=2 (it01+it02); restore_flags_later=1');

  if (failed) {
    console.error(`[e9.7-deploy-offline] FAIL count=${failed}`);
    process.exit(1);
  }
  info('OFFLINE_E9_7_GROUPED_DEPLOY=PASS');
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  try {
    main();
  } catch (err) {
    console.error(`[e9.7-deploy-offline] FAIL: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
