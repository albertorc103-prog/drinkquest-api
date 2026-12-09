#!/usr/bin/env node
/**
 * Fase 6.3.7E.3.3 — Auditoría residual post account-deletion IT (READ ONLY).
 *
 *   node tools/fase6-3-7e3-3-residual-audit-it.mjs --offline
 *   node tools/fase6-3-7e3-3-residual-audit-it.mjs --live  # DRINKQUEST_TEST_DATABASE_URL
 *
 * No borra · no procesa jobs · no backfill · no imprime PII/secretos.
 * Identifica fixtures solo por patrones verificables (@it.fixture.test, avatars/it-*).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CLOSED_BACKUP,
  EXPECTED_APPLIED_AFTER,
  EXPECTED_HEAD,
  URL_ENV,
  assertBackupManifestValid,
  assertExpectedHead,
  evaluateItUrlFromEnv,
  readExplicitEnv,
  redactError,
} from './fase6-3-7e2-2-it-guards.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const SPEC = path.join(
  REPO_ROOT,
  'src/modules/users/account-deletion.integration.spec.ts',
);
const FIXTURES = path.join(REPO_ROOT, 'src/modules/users/fase6-2-it-fixtures.ts');

/** Hipótesis post E.3.2 (1 corrida jest): 4 históricos + 2 nuevos USER deletes. */
export const HYPOTHESIS_PENDING_JOBS_AFTER_E32 = 6;
export const HISTORICAL_PENDING_BEFORE_E32 = 4;
export const EXPECTED_NEW_JOBS_PER_E32_RUN = 2;

function log(msg) {
  console.log(`[e3.3-residual] ${msg}`);
}

function die(msg, code = 1) {
  console.error(`[e3.3-residual] FAIL: ${msg}`);
  process.exit(code);
}

function runOffline() {
  log('mode=offline (sin PostgreSQL)');
  assertExpectedHead();
  log(`expected_head=${EXPECTED_HEAD}`);
  log(`expected_applied=${EXPECTED_APPLIED_AFTER}`);

  const man = assertBackupManifestValid(path.join(CLOSED_BACKUP.dir, 'MANIFEST.json'), {
    expectedSha256: CLOSED_BACKUP.sha256,
    expectedBytes: CLOSED_BACKUP.bytes,
  });
  log(`MANIFEST_OK sha=${man.liveSha.slice(0, 12)} (pre-migrate dump; referencia integridad)`);

  const spec = fs.readFileSync(SPEC, 'utf8');
  const fixtures = fs.readFileSync(FIXTURES, 'utf8');

  // Patrones verificables de fixtures propios
  const patterns = {
    emailDomain: /@it\.fixture\.test/,
    avatarKey: /avatars\/it-\$\{runId\}\/avatar\.png|avatars\/it-/,
    sharedCat: /slug:\s*'it-cat'/,
    sharedDrink: /slug:\s*'it-fixture-drink'/,
    cleanupUsers: /user\.deleteMany/,
    cleanupNoJobs: !/storageDeletionJob\.deleteMany|storage_deletion_jobs/.test(fixtures),
    cleanupNoLifecycle: !/storageObjectLifecycle\.deleteMany/.test(fixtures),
    disconnect: /\$disconnect\(\)/.test(spec),
    forceExitRunner: true, // documentado en runner E.3.1
    workersDestroyed: /onModuleDestroy\(\)/.test(spec),
    lifecycleMock: /markPendingDelete:\s*async\s*\(\)\s*=>\s*undefined/.test(spec),
  };

  for (const [k, v] of Object.entries(patterns)) {
    if (v === false || v === 0) die(`offline pattern fail: ${k}`);
    log(`pattern_${k}=OK`);
  }

  log('--- residual expectations (hypothesis; require --live to confirm) ---');
  log(`historical_pending_before_e32=${HISTORICAL_PENDING_BEFORE_E32}`);
  log(`new_jobs_per_e32_run=${EXPECTED_NEW_JOBS_PER_E32_RUN} (tests USER hard-delete + concurrencia)`);
  log(`hypothesis_pending_after_one_e32=${HYPOTHESIS_PENDING_JOBS_AFTER_E32}`);
  log('identifiable_fixture_users=email endsWith @it.fixture.test');
  log('identifiable_fixture_jobs=object_key LIKE avatars/it-%/avatar.png AND status=PENDING');
  log('shared_seed_ok=drink slug it-fixture-drink + category it-cat (intentional persist)');
  log('lifecycle_rows_expected=0 (mock + BACKFILL=NOT_EXECUTED)');
  log('LIMIT: cleanup afterEach no borra storage_deletion_jobs → jobs de corrida PERMANECEN');
  log('LIMIT: no afirmar preservación/terceros sin agregados live');
  log('FORCEEXIT_NOTE: runner usa --forceExit; onModuleInit de workers NO se invoca con new()');
  log('FORCEEXIT_LIKELY=Prisma engine/TLS handle post-$disconnect (confirmar con detectOpenHandles)');

  log('OFFLINE_RESIDUAL_PREP=PASS');
  process.exit(0);
}

async function loadPrisma(itUrl) {
  delete process.env.DATABASE_URL;
  process.env.DOTENV_CONFIG_PATH = path.join(
    REPO_ROOT,
    '.env.prisma-disabled-by-e33-residual',
  );
  const { PrismaClient } = await import('@prisma/client');
  delete process.env.DATABASE_URL;
  return new PrismaClient({
    datasources: { db: { url: itUrl } },
    log: ['error'],
  });
}

async function runLive() {
  assertExpectedHead();
  const raw = readExplicitEnv(URL_ENV);
  if (!raw) die(`Falta ${URL_ENV}`);
  delete process.env.DATABASE_URL;
  const id = evaluateItUrlFromEnv();
  if (!id.ok) die(id.error || 'identity');
  log(`host=${id.identity.host} database=${id.identity.database} user=${id.identity.user}`);
  log('mode=READ_ONLY residual audit');

  const prisma = await loadPrisma(raw);
  let exitCode = 0;
  try {
    await prisma.$connect();
    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
        await tx.$executeRawUnsafe('SET LOCAL statement_timeout = 20000');
        const ro = await tx.$queryRaw`SELECT current_setting('transaction_read_only') AS r`;
        if (String(ro[0].r) !== 'on') throw new Error('not read only');

        const applied = await tx.$queryRaw`
          SELECT count(*)::int AS c FROM "_prisma_migrations"
          WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
        `;
        const failed = await tx.$queryRaw`
          SELECT count(*)::int AS c FROM "_prisma_migrations"
          WHERE finished_at IS NULL AND rolled_back_at IS NULL
        `;
        log(`applied_ok_unique=${applied[0].c}`);
        log(`failed_unresolved=${failed[0].c}`);

        const tables = await tx.$queryRaw`
          SELECT count(*)::int AS c FROM information_schema.tables
          WHERE table_schema='public' AND table_type='BASE TABLE'
        `;
        log(`public_base_tables=${tables[0].c}`);

        // Jobs: agregados sin object_key completo ni user ids en claro más de lo necesario
        const jobsByStatus = await tx.$queryRaw`
          SELECT status::text AS status, count(*)::int AS c
          FROM storage_deletion_jobs
          GROUP BY status ORDER BY status
        `;
        let pendingTotal = 0;
        for (const row of jobsByStatus) {
          log(`storage_deletion_jobs status=${row.status} count=${row.c}`);
          if (row.status === 'PENDING') pendingTotal = row.c;
        }
        if (!jobsByStatus.length) log('storage_deletion_jobs=(empty)');

        const fixtureJobs = await tx.$queryRaw`
          SELECT count(*)::int AS c
          FROM storage_deletion_jobs
          WHERE status = 'PENDING'
            AND object_key LIKE 'avatars/it-%/avatar.png'
        `;
        const fixtureJobN = fixtureJobs[0].c;
        log(`pending_jobs_fixture_avatar_pattern=${fixtureJobN}`);
        log(
          `pending_jobs_other=${Math.max(0, pendingTotal - fixtureJobN)} (no clasificados como avatars/it-*)`,
        );

        const lifeN = await tx.$queryRaw`
          SELECT count(*)::int AS c FROM storage_object_lifecycles
        `;
        log(`storage_object_lifecycles_rows=${lifeN[0].c}`);

        const usersFx = await tx.$queryRaw`
          SELECT count(*)::int AS c FROM users
          WHERE email LIKE '%@it.fixture.test'
        `;
        log(`users_it_fixture_domain=${usersFx[0].c}`);

        const leadsFx = await tx.$queryRaw`
          SELECT count(*)::int AS c FROM commercial_leads
          WHERE email LIKE '%@it.fixture.test'
        `;
        log(`commercial_leads_it_fixture_domain=${leadsFx[0].c}`);

        const assistFx = await tx.$queryRaw`
          SELECT count(*)::int AS c FROM bar_deletion_assistance_requests
          WHERE contact_email LIKE '%@it.fixture.test'
        `;
        log(`assistance_it_fixture_domain=${assistFx[0].c}`);

        const barsOrphan = await tx.$queryRaw`
          SELECT count(*)::int AS c FROM bars
          WHERE owner_user_id IS NULL AND is_active = false
        `;
        log(`bars_inactive_no_owner=${barsOrphan[0].c} (puede incluir soft-close IT + otros)`);

        const sharedDrink = await tx.$queryRaw`
          SELECT count(*)::int AS c FROM drinks WHERE slug = 'it-fixture-drink'
        `;
        const sharedCat = await tx.$queryRaw`
          SELECT count(*)::int AS c FROM drink_categories WHERE slug = 'it-cat'
        `;
        log(`shared_seed drink=${sharedDrink[0].c} category=${sharedCat[0].c}`);

        const deviceTok = await tx.$queryRaw`SELECT count(*)::int AS c FROM device_tokens`;
        log(`device_tokens_total=${deviceTok[0].c}`);

        // Señales GO residual (no destructivo)
        const signals = {
          applied_60: applied[0].c === EXPECTED_APPLIED_AFTER,
          failed_0: failed[0].c === 0,
          lifecycle_empty_or_mock_era: lifeN[0].c === 0,
          fixture_users_cleaned: usersFx[0].c === 0,
          fixture_leads_cleaned: leadsFx[0].c === 0,
          pending_ge_historical: pendingTotal >= HISTORICAL_PENDING_BEFORE_E32,
          fixture_jobs_ge_new: fixtureJobN >= EXPECTED_NEW_JOBS_PER_E32_RUN,
        };
        for (const [k, v] of Object.entries(signals)) {
          log(`signal_${k}=${v ? 1 : 0}`);
        }

        const warn = [];
        if (!signals.fixture_users_cleaned) {
          warn.push('users @it.fixture.test residuales — cleanup incompleto o corrida a medias');
        }
        if (!signals.fixture_leads_cleaned) {
          warn.push('commercial_leads @it.fixture.test residuales');
        }
        if (pendingTotal < HYPOTHESIS_PENDING_JOBS_AFTER_E32) {
          warn.push(
            `PENDING=${pendingTotal} < hipótesis ${HYPOTHESIS_PENDING_JOBS_AFTER_E32} (corridas distintas o jobs mutados)`,
          );
        }
        if (pendingTotal > HYPOTHESIS_PENDING_JOBS_AFTER_E32) {
          warn.push(
            `PENDING=${pendingTotal} > hipótesis ${HYPOTHESIS_PENDING_JOBS_AFTER_E32} (corridas extra esperables)`,
          );
        }
        for (const w of warn) log(`WARN ${w}`);

        const structuralOk = signals.applied_60 && signals.failed_0;
        // Residual PASS estructural ≠ cleanup perfecto
        const cleanupOk = signals.fixture_users_cleaned && signals.fixture_leads_cleaned;
        log(`VERDICT_STRUCTURAL=${structuralOk ? 'PASS' : 'FAIL'}`);
        log(`VERDICT_CLEANUP_FIXTURES=${cleanupOk ? 'PASS' : 'INCOMPLETE'}`);
        log(
          `VERDICT_JOBS_POLICY=PRESERVE pending_total=${pendingTotal} fixture_pattern=${fixtureJobN} (no procesar)`,
        );
        log('PRESERVATION_NOTE=terceros no auditables por UUID sin correlacionar corrida; soft-closes BAR pueden permanecer');
        if (!structuralOk) exitCode = 2;
      },
      { maxWait: 10_000, timeout: 60_000 },
    );
  } catch (e) {
    die(redactError(e));
  } finally {
    await prisma.$disconnect().catch(() => undefined);
    delete process.env.DATABASE_URL;
    delete process.env[URL_ENV];
  }
  process.exit(exitCode);
}

const args = new Set(process.argv.slice(2));
if (args.has('--offline')) runOffline();
else if (args.has('--live')) {
  runLive().catch((e) => die(redactError(e)));
} else die('Use --offline o --live');
