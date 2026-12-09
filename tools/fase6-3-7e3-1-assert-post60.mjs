#!/usr/bin/env node
/**
 * Preflight post-60 migraciones (READ ONLY) para E.3.1.
 *
 *   node tools/fase6-3-7e3-1-assert-post60.mjs --offline
 *   node tools/fase6-3-7e3-1-assert-post60.mjs --live   # requiere DRINKQUEST_TEST_DATABASE_URL
 *
 * No migrate · no backfill · no procesa jobs · no imprime secretos.
 */
import {
  EXPECTED_APPLIED_AFTER,
  EXPECTED_HEAD,
  EXPECTED_PENDING,
  URL_ENV,
  assertExpectedHead,
  evaluateItUrlFromEnv,
  readExplicitEnv,
  redactError,
} from './fase6-3-7e2-2-it-guards.mjs';

function log(msg) {
  console.log(`[e3.1-post60] ${msg}`);
}

function die(msg, code = 1) {
  console.error(`[e3.1-post60] FAIL: ${msg}`);
  process.exit(code);
}

function runOffline() {
  assertExpectedHead();
  log(`expected_head=${EXPECTED_HEAD}`);
  log(`expected_applied=${EXPECTED_APPLIED_AFTER}`);
  log(`expected_pending_names_applied=${EXPECTED_PENDING.join(',')}`);
  log('mode=offline (sin conexión)');
  log('POST60_OFFLINE=PASS');
  process.exit(0);
}

async function runLive() {
  assertExpectedHead();
  const raw = readExplicitEnv(URL_ENV);
  if (!raw) die(`Falta ${URL_ENV}`);
  delete process.env.DATABASE_URL;
  const id = evaluateItUrlFromEnv();
  if (!id.ok) die(id.error || 'identity');
  log(`host=${id.identity.host} database=${id.identity.database} user=${id.identity.user}`);

  process.env.DOTENV_CONFIG_PATH = 'nul';
  const { PrismaClient } = await import('@prisma/client');
  delete process.env.DATABASE_URL;
  const prisma = new PrismaClient({
    datasources: { db: { url: raw } },
    log: ['error'],
  });

  try {
    await prisma.$connect();
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
      await tx.$executeRawUnsafe('SET LOCAL statement_timeout = 15000');
      const applied = await tx.$queryRaw`
        SELECT count(*)::int AS c FROM "_prisma_migrations"
        WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
      `;
      const failed = await tx.$queryRaw`
        SELECT count(*)::int AS c FROM "_prisma_migrations"
        WHERE finished_at IS NULL AND rolled_back_at IS NULL
      `;
      const appliedN = applied[0].c;
      const failedN = failed[0].c;
      let missing = 0;
      for (const name of EXPECTED_PENDING) {
        const rows = await tx.$queryRaw`
          SELECT count(*)::int AS c FROM "_prisma_migrations"
          WHERE migration_name = ${name}
            AND finished_at IS NOT NULL AND rolled_back_at IS NULL
        `;
        if (rows[0].c < 1) missing += 1;
      }
      // Agregado jobs PENDING (sin PII): solo conteo
      const pendingJobs = await tx.$queryRaw`
        SELECT count(*)::int AS c FROM storage_deletion_jobs WHERE status = 'PENDING'
      `;
      log(`applied_ok_unique=${appliedN}`);
      log(`failed_unresolved=${failedN}`);
      log(`hardening_migrations_missing=${missing}`);
      log(`storage_deletion_jobs_pending_count=${pendingJobs[0].c}`);
      log('POLICY: no procesar jobs pendientes históricos; no cleanup global');
      const ok =
        appliedN === EXPECTED_APPLIED_AFTER && failedN === 0 && missing === 0;
      log(`VERDICT=${ok ? 'POST60_PASS' : 'POST60_FAIL'}`);
      if (!ok) process.exitCode = 2;
    });
  } catch (e) {
    die(redactError(e));
  } finally {
    await prisma.$disconnect().catch(() => undefined);
    delete process.env.DATABASE_URL;
    delete process.env[URL_ENV];
  }
  process.exit(process.exitCode || 0);
}

const args = new Set(process.argv.slice(2));
if (args.has('--offline')) runOffline();
else if (args.has('--live')) {
  runLive().catch((e) => die(redactError(e)));
} else die('Use --offline o --live');
