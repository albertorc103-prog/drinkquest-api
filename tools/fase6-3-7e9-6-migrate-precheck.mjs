#!/usr/bin/env node
/**
 * E.9.6 — Precheck offline de migraciones (62) + expand-only e93/e94.
 * No aplica migrate. No escribe en DB.
 * Remoto (_prisma_migrations) solo si DRINKQUEST_IT_MIGRATE_PRECHECK=1 + URL IT.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  AUTHORIZED_IT_DATABASE,
  PINNED_IT_HOST,
  PINNED_IT_USER,
  isAuthorizedIntegrationTarget,
  isBlockedProductionLikeHost,
  parseDatabaseUrl,
} from './db-url-identity.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '..');
const MIGRATIONS_DIR = path.join(REPO, 'prisma', 'migrations');

export const E9_PENDING_MIGRATIONS = Object.freeze([
  '20261216120000_e93_commercial_policies',
  '20261216140000_e94_trial_eligibility',
]);

function info(msg) {
  console.log(`[e9.6-migrate-precheck] ${msg}`);
}

export function listLocalMigrations() {
  const dirs = fs
    .readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^\d{14}_/.test(d.name))
    .map((d) => d.name)
    .sort();
  return dirs;
}

export function assertExpandOnlySql(migrationName) {
  const sqlPath = path.join(MIGRATIONS_DIR, migrationName, 'migration.sql');
  const sql = fs.readFileSync(sqlPath, 'utf8');
  const lower = sql.toLowerCase();
  const destructive = [
    /drop\s+table\b/,
    /drop\s+column\b/,
    /alter\s+table\s+".+"\s+rename\b/,
    /truncate\b/,
  ];
  for (const re of destructive) {
    if (re.test(lower)) {
      throw new Error(`expand_only_violation migration=${migrationName} pattern=${re}`);
    }
  }
  if (!/add\s+column|create\s+table|create\s+type|create\s+index|alter\s+column.+drop\s+not\s+null/i.test(sql)) {
    info(`note=migration_has_limited_ddl name=${migrationName}`);
  }
  return true;
}

export function runOffline() {
  const all = listLocalMigrations();
  if (all.length !== 62) {
    throw new Error(`migration_count_expected_62 got=${all.length}`);
  }
  for (const name of E9_PENDING_MIGRATIONS) {
    if (!all.includes(name)) throw new Error(`e9_migration_missing=${name}`);
    assertExpandOnlySql(name);
  }
  info(`local_migrations_count=${all.length}`);
  info(`e9_pending_expected=${E9_PENDING_MIGRATIONS.join(',')}`);
  info('expand_only_e93_e94=PASS');
  info('it02_compat=expand_only_old_client_ignores_new_columns');
  info('it02_deploy=0 (SHA anterior autorizado)');
  info('apply_migrate=blocked_until_backup_approved_and_write_authorized');
  info('failed_migrations_remote=check_with_MIGRATE_PRECHECK=1');
  info('OFFLINE_E9_6_MIGRATE_PRECHECK=PASS');
  return all;
}

async function runRemotePrecheck(env = process.env) {
  if (String(env.DRINKQUEST_IT_MIGRATE_PRECHECK || '') !== '1') {
    throw new Error('migrate_precheck_remote_not_authorized');
  }
  if (String(env.DRINKQUEST_IT_WRITE_AUTHORIZED || '') === '1') {
    throw new Error('migrate_precheck_must_not_enable_write');
  }
  const raw = String(env.DRINKQUEST_TEST_DATABASE_URL || '').trim();
  if (!raw) throw new Error('DRINKQUEST_TEST_DATABASE_URL_required');
  const identity = parseDatabaseUrl(raw);
  if (!identity.ok) throw new Error(`url_invalid=${identity.error}`);
  if (isBlockedProductionLikeHost(identity.host)) throw new Error('prod_host_rejected');
  if (!isAuthorizedIntegrationTarget(identity)) throw new Error('it_target_rejected');
  if (identity.database !== AUTHORIZED_IT_DATABASE) throw new Error('db_pin_mismatch');
  if (identity.host !== PINNED_IT_HOST && !String(identity.host).startsWith('dpg-dc70vra9')) {
    throw new Error('host_pin_mismatch');
  }
  info(`remote_host_ok user_pin=${PINNED_IT_USER} db=${AUTHORIZED_IT_DATABASE}`);
  info('remote_sql_not_executed_in_this_tool=1');
  info(
    'owner_should_run: SELECT migration_name, finished_at, rolled_back_at, logs FROM _prisma_migrations ORDER BY started_at',
  );
  info('expect_pending_if_not_applied=e93,e94');
  info('expect_failed_count=0');
  info('REMOTE_PRECHECK_HINT=DONE');
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  const mode = process.argv[2] || 'offline';
  try {
    if (mode === 'offline') runOffline();
    else if (mode === 'remote-hint') await runRemotePrecheck(process.env);
    else throw new Error('mode_rejected');
  } catch (err) {
    console.error(`[e9.6-migrate-precheck] FAIL: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
