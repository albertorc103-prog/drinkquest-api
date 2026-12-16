#!/usr/bin/env node
/**
 * Postvalidación READ ONLY tras migrate IT.
 *
 *   node tools/fase6-3-7e2-2-postvalidate-it.mjs --offline-guards
 *   node tools/fase6-3-7e2-2-postvalidate-it.mjs   # requiere URL IT; conecta RO
 *
 * Perfil vía DRINKQUEST_IT_MIGRATE_PROFILE=E2|E9 (default E2):
 *   E2 → applied=60, pending device/storage aplicadas, structural FCM/lifecycle
 *   E9 → applied=62, pending e93/e94 aplicadas, structural commercial/trial
 * Backfill lifecycle NO se ejecuta aquí.
 */
import {
  MIGRATE_PROFILES,
  URL_ENV,
  evaluateItUrlFromEnv,
  fail,
  info,
  readExplicitEnv,
  redactError,
  resolveMigrateProfile,
} from './fase6-3-7e2-2-it-guards.mjs';

async function loadPrismaIsolated(itUrl) {
  delete process.env.DATABASE_URL;
  process.env.DOTENV_CONFIG_PATH = 'nul';
  const { PrismaClient } = await import('@prisma/client');
  delete process.env.DATABASE_URL;
  return new PrismaClient({
    datasources: { db: { url: itUrl } },
    log: ['error'],
  });
}

function runOfflineGuards() {
  const profile = resolveMigrateProfile();
  info('--- postvalidate offline guards ---');
  info(`migrate_profile=${profile.id}`);
  info(`expected_applied_after=${profile.expectedAppliedAfter}`);
  info(`pending_names=${profile.expectedPending.join(',') || '(none)'}`);
  info(`structural=${profile.structural}`);
  info('backfill=SEPARATE_PHASE');
  info(`E2_compat_applied_after=${MIGRATE_PROFILES.E2.expectedAppliedAfter}`);
  info(`E9_applied_after=${MIGRATE_PROFILES.E9.expectedAppliedAfter}`);
  info('POSTVALIDATE_OFFLINE_GUARDS=PASS');
  process.exit(0);
}

async function runLive() {
  const profile = resolveMigrateProfile();
  const raw = readExplicitEnv(URL_ENV);
  if (!raw) fail(`Falta ${URL_ENV}`);
  delete process.env.DATABASE_URL;
  const id = evaluateItUrlFromEnv();
  if (!id.ok) fail(id.error || 'identity');
  info(`migrate_profile=${profile.id}`);
  info(`host=${id.identity.host} database=${id.identity.database} user=${id.identity.user}`);
  info(`expected_applied_after=${profile.expectedAppliedAfter}`);

  const prisma = await loadPrismaIsolated(raw);
  let exitCode = 0;
  try {
    await prisma.$connect();
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
      await tx.$executeRawUnsafe('SET LOCAL statement_timeout = 15000');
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
      const appliedN = applied[0].c;
      const failedN = failed[0].c;
      info(`applied_ok_unique=${appliedN}`);
      info(`failed_unresolved=${failedN}`);

      let pendingLeft = 0;
      for (const name of profile.expectedPending) {
        const rows = await tx.$queryRaw`
          SELECT count(*)::int AS c FROM "_prisma_migrations"
          WHERE migration_name = ${name}
            AND finished_at IS NOT NULL AND rolled_back_at IS NULL
        `;
        if (rows[0].c < 1) pendingLeft += 1;
      }
      info(`pending_expected_still_missing=${pendingLeft}`);

      let structuralOk = true;
      if (profile.structural === 'e2_fcm_lifecycle') {
        const fam = await tx.$queryRaw`
          SELECT count(*)::int AS c FROM information_schema.columns
          WHERE table_schema='public' AND table_name='device_tokens' AND column_name='family_id'
        `;
        info(`device_tokens_family_id=${fam[0].c}`);
        const life = await tx.$queryRaw`
          SELECT count(*)::int AS c FROM information_schema.tables
          WHERE table_schema='public' AND table_name='storage_object_lifecycles'
        `;
        info(`storage_object_lifecycles=${life[0].c}`);
        const deferred = await tx.$queryRaw`
          SELECT count(*)::int AS c
          FROM pg_enum e
          JOIN pg_type t ON e.enumtypid = t.oid
          WHERE t.typname = 'StorageDeletionJobStatus' AND e.enumlabel = 'DEFERRED'
        `;
        info(`enum_deferred=${deferred[0].c}`);
        structuralOk = fam[0].c === 1 && life[0].c === 1 && deferred[0].c === 1;
      } else if (profile.structural === 'e9_commercial') {
        const grace = await tx.$queryRaw`
          SELECT count(*)::int AS c FROM information_schema.columns
          WHERE table_schema='public' AND table_name='bar_subscriptions' AND column_name='grace_started_at'
        `;
        info(`bar_subscriptions_grace_started_at=${grace[0].c}`);
        const events = await tx.$queryRaw`
          SELECT count(*)::int AS c FROM information_schema.tables
          WHERE table_schema='public' AND table_name='stripe_webhook_events'
        `;
        info(`stripe_webhook_events=${events[0].c}`);
        const trial = await tx.$queryRaw`
          SELECT count(*)::int AS c FROM information_schema.tables
          WHERE table_schema='public' AND table_name='bar_trial_eligibility'
        `;
        info(`bar_trial_eligibility=${trial[0].c}`);
        const exceptions = await tx.$queryRaw`
          SELECT count(*)::int AS c FROM information_schema.tables
          WHERE table_schema='public' AND table_name='bar_trial_admin_exceptions'
        `;
        info(`bar_trial_admin_exceptions=${exceptions[0].c}`);
        structuralOk =
          grace[0].c === 1 && events[0].c === 1 && trial[0].c === 1 && exceptions[0].c === 1;
      } else {
        throw new Error(`structural_unknown=${profile.structural}`);
      }

      const ok =
        appliedN === profile.expectedAppliedAfter &&
        failedN === 0 &&
        pendingLeft === 0 &&
        structuralOk;
      info(`VERDICT=${ok ? 'POSTVALIDATE_PASS' : 'POSTVALIDATE_FAIL'}`);
      if (!ok) exitCode = 2;
    });
  } catch (e) {
    fail(redactError(e));
  } finally {
    await prisma.$disconnect().catch(() => undefined);
    delete process.env.DATABASE_URL;
    delete process.env[URL_ENV];
  }
  process.exit(exitCode);
}

const args = new Set(process.argv.slice(2));
if (args.has('--offline-guards')) runOfflineGuards();
else runLive();
