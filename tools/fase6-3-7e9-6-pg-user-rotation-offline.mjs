#!/usr/bin/env node
/**
 * Validación offline exclusiva de rotación PG user → drinkquest_test_v2.
 * No conecta a red. No imprime secretos.
 */
import { pathToFileURL } from 'node:url';
import {
  LEGACY_COMPROMISED_IT_USERS,
  PINNED_IT_USER,
  isLegacyCompromisedItUser,
  parseDatabaseUrl,
} from './db-url-identity.mjs';
import {
  CLOSED_BACKUP_E9,
  assertBackupManifestValid,
  evaluateItUrlFromEnv,
} from './fase6-3-7e2-2-it-guards.mjs';
import { assertPostgresItIdentity } from './fase6-3-7e4-7-it-pg-identity.mjs';

function info(msg) {
  console.log(`[e9.6-pg-rotation] ${msg}`);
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

  ok('pinned_user_is_v2', PINNED_IT_USER === 'drinkquest_test_v2');
  ok('legacy_list_has_old', LEGACY_COMPROMISED_IT_USERS.includes('drinkquest_test'));
  ok('legacy_detector', isLegacyCompromisedItUser('drinkquest_test') === true);
  ok('v2_not_legacy', isLegacyCompromisedItUser('drinkquest_test_v2') === false);

  const host = 'dpg-dc70vra9lscs73br5j0g-a.ohio-postgres.render.com';
  const db = 'drinkquest_integration_test';
  const goodUrl = `postgresql://drinkquest_test_v2:synth@${host}:5432/${db}?sslmode=require`;
  const badUrl = `postgresql://drinkquest_test:synth@${host}:5432/${db}?sslmode=require`;

  process.env.DRINKQUEST_TEST_DATABASE_URL = goodUrl;
  delete process.env.DATABASE_URL;
  const good = evaluateItUrlFromEnv();
  ok('accept_v2_identity', good.ok === true);

  process.env.DRINKQUEST_TEST_DATABASE_URL = badUrl;
  const bad = evaluateItUrlFromEnv();
  ok('reject_legacy_identity', bad.ok === false);

  let cloudReject = false;
  try {
    assertPostgresItIdentity(badUrl, { expectedHost: host, expectedDb: db });
  } catch (e) {
    cloudReject = String(e.message || '').includes('legacy_compromised');
  }
  ok('cloud_it_rejects_legacy_user', cloudReject);

  let cloudAccept = false;
  try {
    assertPostgresItIdentity(goodUrl, {
      expectedHost: host,
      expectedDb: db,
      expectedUser: 'drinkquest_test_v2',
    });
    cloudAccept = true;
  } catch {
    cloudAccept = false;
  }
  ok('cloud_it_accepts_v2_with_pin', cloudAccept);

  // IT-02 compat: sin expectedUser, v2 sigue OK (solo exige user no vacío + no legacy en código nuevo)
  let it02Compat = false;
  try {
    assertPostgresItIdentity(goodUrl, { expectedHost: host, expectedDb: db });
    it02Compat = true;
  } catch {
    it02Compat = false;
  }
  ok('it02_style_accepts_v2_without_user_pin', it02Compat);

  // Respaldo histórico con credencial anterior NO se invalida
  const man = `${CLOSED_BACKUP_E9.dir}\\MANIFEST.json`;
  try {
    assertBackupManifestValid(man, {
      expectedSha256: CLOSED_BACKUP_E9.sha256,
      expectedBytes: CLOSED_BACKUP_E9.bytes,
    });
    ok('historical_backup_still_valid', true);
  } catch (e) {
    ok(`historical_backup_still_valid (${e.message})`, false);
  }

  // parse identity still sees host/db
  const id = parseDatabaseUrl(goodUrl);
  ok('host_db_unchanged', id.ok && id.database === db && id.host === host);

  delete process.env.DRINKQUEST_TEST_DATABASE_URL;
  if (failed) {
    console.error(`[e9.6-pg-rotation] FAIL count=${failed}`);
    process.exit(1);
  }
  info('PG_USER_ROTATION_OFFLINE=PASS');
  info('IT02_SHA_COMPAT=keep_5fd345f7_no_user_pin_in_runtime');
  info('RESTORE_MUST_NEVER_USE_drinkquest_test=1');
  info('EXTERNAL_PG_BLOCKED=stripe_live_runner_needs_no_pg');
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  try {
    main();
  } catch (err) {
    console.error(`[e9.6-pg-rotation] FAIL: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
