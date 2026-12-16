#!/usr/bin/env node
/**
 * Validación offline Cloud IT (E.4.7). Sin red Redis/PG.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import {
  assertRedisItIdentity,
  PINNED_REDIS_IT_HOST,
  PINNED_REDIS_IT_PRIVATE_HOST,
} from './fase6-3-7e4-3-redis-it-identity.mjs';
import { buildSecureIoredisOptions, createSecureRedisClient } from './fase6-3-7e4-3-redis-it-connect.mjs';
import { assertPostgresItIdentity } from './fase6-3-7e4-7-it-pg-identity.mjs';
import { assertCloudItEnvironment, isHarnessRunAuthorized } from './fase6-3-7e4-7-it-env-guard.mjs';

function info(msg) { console.log(`[e4.7-offline] ${msg}`); }
function fail(msg) { console.error(`[e4.7-offline] FAIL: ${msg}`); process.exit(1); }

function expectThrow(fn, needle) {
  try {
    fn();
    throw new Error(`expected_throw_missed:${needle}`);
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    if (m.startsWith('expected_throw_missed:')) throw e;
    if (needle && !String(m).includes(needle)) {
      throw new Error(`throw_mismatch want=${needle} got=${m}`);
    }
  }
}

const sid = PINNED_REDIS_IT_PRIVATE_HOST;
const pgHost = 'dpg-dc70vra9lscs73br5j0g-a';

(async () => {
  try {
    info('begin');

    // 1) External guard preserved
    assertRedisItIdentity(`rediss://${sid}:pw@${PINNED_REDIS_IT_HOST}:6379`, {
      mode: 'external',
      expectedHost: PINNED_REDIS_IT_HOST,
      expectedServiceId: sid,
    });
    expectThrow(
      () => assertRedisItIdentity(`redis://${sid}:pw@${PINNED_REDIS_IT_HOST}:6379`, {
        mode: 'external',
        expectedHost: PINNED_REDIS_IT_HOST,
        expectedServiceId: sid,
      }),
      'rediss',
    );
    info('external_tls_guard=PASS');

    // 2) Private Redis
    const priv = assertRedisItIdentity(`redis://default:pw@${sid}:6379`, {
      mode: 'private',
      expectedHost: sid,
      expectedServiceId: sid,
    });
    if (priv.tlsRequired !== false) throw new Error('private_tls_flag');
    expectThrow(
      () => assertRedisItIdentity(`rediss://default:pw@${sid}:6379`, {
        mode: 'private',
        expectedHost: sid,
        expectedServiceId: sid,
      }),
      'redis_private',
    );
    expectThrow(
      () => assertRedisItIdentity(`redis://default:pw@${PINNED_REDIS_IT_HOST}:6379`, {
        mode: 'private',
        expectedHost: sid,
        expectedServiceId: sid,
      }),
      'external_host',
    );
    expectThrow(
      () => assertRedisItIdentity(`redis://default@${sid}:6379`, {
        mode: 'private',
        expectedHost: sid,
        expectedServiceId: sid,
      }),
      'password',
    );
    const pOpts = buildSecureIoredisOptions(priv, 'pw');
    if (pOpts.tls) throw new Error('private_opts_tls');
    const pClient = createSecureRedisClient(priv, 'pw');
    if (pClient.options.tls) throw new Error('private_client_tls');
    pClient.disconnect();
    info('private_redis_guard=PASS');

    // 3) PG IT
    assertPostgresItIdentity(
      `postgresql://drinkquest_test_v2:synth@${pgHost}:5432/drinkquest_integration_test`,
      { expectedHost: pgHost },
    );
    expectThrow(
      () => assertPostgresItIdentity(
        `postgresql://u:p@${pgHost}:5432/drinkquest`,
        { expectedHost: pgHost },
      ),
      'pg_db',
    );
    expectThrow(
      () => assertPostgresItIdentity(
        `postgresql://u:p@drinkquest-db:5432/drinkquest_integration_test`,
        { expectedHost: 'drinkquest-db' },
      ),
      'prod',
    );
    info('pg_guard=PASS');

    // 4) Cloud IT env / anti-prod
    const baseEnv = {
      DRINKQUEST_IT_ENV: '1',
      DRINKQUEST_IT_INSTANCE_ID: 'it-01',
      SKIP_DB_SEED: '1',
      SKIP_CATALOG_SYNC: '1',
      DRINKQUEST_IT_MIGRATE_ON_BOOT: '0',
      MAIL_ENABLED: 'false',
      JWT_ACCESS_SECRET: 'x'.repeat(32),
      JWT_REFRESH_SECRET: 'y'.repeat(32),
      DATABASE_URL: `postgresql://drinkquest_test_v2:synth@${pgHost}:5432/drinkquest_integration_test`,
      DRINKQUEST_IT_PG_HOST_PIN: pgHost,
      DRINKQUEST_IT_PG_DB_PIN: 'drinkquest_integration_test',
      DRINKQUEST_IT_REDIS_MODE: 'private',
      DRINKQUEST_IT_REDIS_HOST_PIN: sid,
      DRINKQUEST_IT_REDIS_SERVICE_ID: sid,
      REDIS_URL: `redis://default:synth@${sid}:6379`,
      DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER: '1',
      DRINKQUEST_IT_DISABLE_SUBSCRIPTION_CANCELLATION_WORKER: '1',
    };
    const ok = assertCloudItEnvironment(baseEnv);
    if (!ok.ok) throw new Error('env_guard_fail');
    expectThrow(() => assertCloudItEnvironment({ ...baseEnv, DRINKQUEST_IT_ENV: '0' }), 'it_env');
    expectThrow(() => assertCloudItEnvironment({ ...baseEnv, SKIP_DB_SEED: '0' }), 'skip_db_seed');
    expectThrow(() => assertCloudItEnvironment({ ...baseEnv, DRINKQUEST_IT_MIGRATE_ON_BOOT: '1' }), 'migrate');
    expectThrow(() => assertCloudItEnvironment({ ...baseEnv, STRIPE_SECRET_KEY: 'sk_live_xxx' }), 'stripe');
    expectThrow(() => assertCloudItEnvironment({ ...baseEnv, STRIPE_SECRET_KEY: 'rk_live_xxx' }), 'stripe_live');
    expectThrow(
      () => assertCloudItEnvironment({
        ...baseEnv,
        DATABASE_URL: `postgresql://u:p@${pgHost}:5432/drinkquest`,
      }),
      'pg_db',
    );
    expectThrow(
      () => assertCloudItEnvironment({
        ...baseEnv,
        DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER: '0',
      }),
      'storage_deletion_worker_disable_flag_must_be_truthy',
    );
    expectThrow(
      () => assertCloudItEnvironment({
        ...baseEnv,
        DRINKQUEST_IT_DISABLE_SUBSCRIPTION_CANCELLATION_WORKER: '0',
      }),
      'subscription_cancellation_worker_disable_flag_must_be_truthy',
    );
    info('cloud_env_guard=PASS');
    info('cloud_it_fail_closed_worker_flag=PASS');

    // 5) Autorización harness / ejecución única
    if (isHarnessRunAuthorized(baseEnv)) throw new Error('harness_should_be_off');
    if (!isHarnessRunAuthorized({
      ...baseEnv,
      DRINKQUEST_IT_REDIS_TEST_AUTHORIZED: '1',
      DRINKQUEST_IT_RUN_REDIS_HARNESS: '1',
    })) throw new Error('harness_should_be_on');
    info('harness_auth_gate=PASS');

    // Marker single-flight E.4.12: hash completo (no prefijo 8)
    const { hashHarnessRunId, runOfflineHarnessMarkerSuite } = await import(
      './fase6-3-7e4-7-harness-run-marker.mjs'
    );
    const token = 'offline-run-token-001';
    const runHash = hashHarnessRunId(token);
    if (runHash.length !== 64) throw new Error('run_hash_len');
    const marker = path.join(os.tmpdir(), `dq-it-redis-harness-done-${runHash}`);
    try { fs.unlinkSync(marker); } catch { /* ignore */ }
    fs.writeFileSync(marker, 'ok\n');
    if (!fs.existsSync(marker)) throw new Error('marker_missing');
    fs.unlinkSync(marker);
    for (const line of await runOfflineHarnessMarkerSuite()) info(`marker_${line}`);
    info('restart_marker_model=PASS');

    // 6) Start script exists + Linux runner
    const tools = path.dirname(fileURLToPath(import.meta.url));
    const startJs = path.join(tools, 'fase6-3-7e4-7-it-render-start.mjs');
    const sh = path.join(tools, 'fase6-3-7e4-7-run-redis-it-cloud.sh');
    if (!fs.existsSync(startJs)) throw new Error('start_script_missing');
    if (!fs.existsSync(sh)) throw new Error('cloud_sh_missing');
    info('start_and_linux_runner_present=PASS');

    // 7) Start script fails closed without IT env (no API start)
    const r = spawnSync(process.execPath, [startJs], {
      cwd: path.resolve(tools, '..'),
      env: { ...process.env, DRINKQUEST_IT_ENV: '0' },
      encoding: 'utf8',
    });
    if (r.status === 0) throw new Error('start_should_fail_without_it_env');
    info('start_rejects_non_it=PASS');

    // 8) Natural process model: spawnSync harness --offline still works
    const harness = path.join(tools, 'fase6-3-7e4-3-redis-it-harness.mjs');
    const h = spawnSync(process.execPath, [harness, '--offline'], {
      cwd: path.resolve(tools, '..'),
      encoding: 'utf8',
    });
    if (h.status !== 0) throw new Error(`harness_offline_fail:${h.status}`);
    if (!/OFFLINE_HARNESS=PASS/.test(h.stdout || '')) throw new Error('harness_offline_marker');
    info('harness_offline_natural_exit=PASS');

    info('OFFLINE_CLOUD_IT=PASS');
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
  }
})();
