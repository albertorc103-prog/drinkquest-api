#!/usr/bin/env node
/**
 * Fase 6.3.7E.2.4 — Auditoría estructural post-migrate IT (READ ONLY).
 *
 *   node tools/fase6-3-7e2-4-post-audit-it.mjs --offline
 *   node tools/fase6-3-7e2-4-post-audit-it.mjs --live   # requiere DRINKQUEST_TEST_DATABASE_URL
 *
 * No backfill · no restore · no mutate · no imprime PII/secretos.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CLOSED_BACKUP,
  EXPECTED_APPLIED_AFTER,
  EXPECTED_HEAD,
  EXPECTED_PENDING,
  URL_ENV,
  assertBackupManifestValid,
  assertExpectedHead,
  evaluateItUrlFromEnv,
  readExplicitEnv,
  redactError,
} from './fase6-3-7e2-2-it-guards.mjs';
import {
  classifyRemoteChecksum,
  listLocalMigrations,
} from './fase6-3-7e2-1-postgresql-it-preflight.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const PREFLIGHT_JS = path.join(__dirname, 'fase6-3-7e2-1-postgresql-it-preflight.mjs');

const FCM_INDEXES = [
  'device_tokens_family_id_idx',
  'device_tokens_user_id_family_id_idx',
];
const LIFE_INDEXES = [
  'storage_object_lifecycles_object_key_key',
  'storage_object_lifecycles_status_updated_at_idx',
  'storage_object_lifecycles_owner_user_id_status_idx',
];
const LIFE_COLUMNS = [
  { name: 'id', udt: 'uuid', nullable: 'NO' },
  { name: 'object_key', udt: 'text', nullable: 'NO' },
  { name: 'status', udt: 'StorageObjectLifecycleStatus', nullable: 'NO' },
  { name: 'owner_user_id', udt: 'uuid', nullable: 'YES' },
  { name: 'folder', udt: 'text', nullable: 'NO' },
  { name: 'pending_delete_at', udt: 'timestamp', nullable: 'YES' },
  { name: 'deleting_at', udt: 'timestamp', nullable: 'YES' },
  { name: 'deleted_at', udt: 'timestamp', nullable: 'YES' },
  { name: 'last_job_id', udt: 'uuid', nullable: 'YES' },
  { name: 'created_at', udt: 'timestamp', nullable: 'NO' },
  { name: 'updated_at', udt: 'timestamp', nullable: 'NO' },
];
const LIFE_ENUM_LABELS = ['ACTIVE', 'PENDING_DELETE', 'DELETING', 'DELETED'];
const JOB_STATUS_LABELS = [
  'PENDING',
  'PROCESSING',
  'DEFERRED',
  'COMPLETED',
  'FAILED',
  'ABANDONED',
];

function log(msg) {
  console.log(`[e2.4-post-audit] ${msg}`);
}

function die(msg, code = 1) {
  console.error(`[e2.4-post-audit] FAIL: ${msg}`);
  process.exit(code);
}

function readDumpListText(backupDir) {
  const listPath = path.join(backupDir, 'pg_restore_list.txt');
  if (fs.existsSync(listPath)) return fs.readFileSync(listPath, 'utf8');
  const dumpPath = path.join(backupDir, CLOSED_BACKUP.dumpFile);
  const pgRestoreCandidates = [
    ...String(
      spawnSync('where.exe', ['pg_restore'], { encoding: 'utf8' }).stdout || '',
    )
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean),
    'C:\\Program Files\\PostgreSQL\\18\\bin\\pg_restore.exe',
    'C:\\Program Files\\PostgreSQL\\17\\bin\\pg_restore.exe',
  ];
  const bin = pgRestoreCandidates.find((p) => p && fs.existsSync(p));
  if (!bin) die('pg_restore no disponible para inventariar dump');
  const r = spawnSync(bin, ['--list', dumpPath], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  if (r.status !== 0) die(`pg_restore --list exit=${r.status}`);
  return String(r.stdout || '');
}

function inventoryDumpOffline(backupDir) {
  log('--- dump inventory (pre-migrate snapshot; sin restore) ---');
  const text = readDumpListText(backupDir);
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  log(`pg_restore_list_lines=${lines.length}`);
  if (lines.length !== CLOSED_BACKUP.pgRestoreListLines) {
    die(
      `list lines=${lines.length} ≠ CLOSED_BACKUP ${CLOSED_BACKUP.pgRestoreListLines}`,
    );
  }

  const has = (re) => lines.some((l) => re.test(l));
  const checks = [
    ['TABLE device_tokens', /TABLE public device_tokens\b/, true],
    ['TABLE DATA device_tokens', /TABLE DATA public device_tokens\b/, true],
    ['INDEX device_tokens_token_key', /INDEX public device_tokens_token_key\b/, true],
    ['INDEX device_tokens_user_id_idx', /INDEX public device_tokens_user_id_idx\b/, true],
    ['TYPE StorageDeletionJobStatus', /TYPE public StorageDeletionJobStatus\b/, true],
    // Post-migrate objects MUST be absent in pre-migrate dump
    ['NO TABLE storage_object_lifecycles', /TABLE public storage_object_lifecycles\b/, false],
    ['NO TYPE StorageObjectLifecycleStatus', /TYPE public StorageObjectLifecycleStatus\b/, false],
    ['NO INDEX family_id FCM', /INDEX public device_tokens_family_id_idx\b/, false],
    ['NO INDEX user_id_family_id FCM', /INDEX public device_tokens_user_id_family_id_idx\b/, false],
  ];

  let ok = true;
  for (const [label, re, expectPresent] of checks) {
    const present = has(re);
    const pass = present === expectPresent;
    log(`dump_toc ${label}=${pass ? 'PASS' : 'FAIL'} present=${present ? 1 : 0}`);
    if (!pass) ok = false;
  }
  if (!ok) die('inventario dump TOC no coincide con snapshot pre-migrate');

  log('LIMIT: pg_restore --list no aporta row counts ni valores de enum; no prueba preservación total de datos.');
  log('LIMIT: comparación de conteos históricos requiere --live READ ONLY vs agregados; sin PII.');
  log('DUMP_INVENTORY_OFFLINE=PASS');
  return { lines: lines.length };
}

function assertStaticSchemaSqlAlignment() {
  log('--- static schema.prisma ↔ SQL alignment ---');
  const fcmSql = fs.readFileSync(
    path.join(
      REPO_ROOT,
      'prisma/migrations/20261207200000_device_token_session_family/migration.sql',
    ),
    'utf8',
  );
  const lifeSql = fs.readFileSync(
    path.join(
      REPO_ROOT,
      'prisma/migrations/20261208120000_storage_object_lifecycle_r2/migration.sql',
    ),
    'utf8',
  );
  const schema = fs.readFileSync(path.join(REPO_ROOT, 'prisma/schema.prisma'), 'utf8');

  const need = [
    [fcmSql, /ADD COLUMN IF NOT EXISTS "family_id" UUID/],
    [fcmSql, /device_tokens_family_id_idx/],
    [fcmSql, /device_tokens_user_id_family_id_idx/],
    [lifeSql, /CREATE TYPE "StorageObjectLifecycleStatus"/],
    [lifeSql, /ADD VALUE 'DEFERRED'/],
    [lifeSql, /CREATE TABLE "storage_object_lifecycles"/],
    [lifeSql, /storage_object_lifecycles_object_key_key/],
    [schema, /familyId\s+String\?\s+@map\("family_id"\)/],
    [schema, /model StorageObjectLifecycle/],
    [schema, /enum StorageObjectLifecycleStatus/],
    [schema, /DEFERRED/],
  ];
  for (const [src, re] of need) {
    if (!re.test(src)) die(`static mismatch: ${re}`);
  }
  if (/^\s*INSERT\s+INTO/im.test(lifeSql.replace(/--[^\n]*/g, ''))) {
    // uncommented INSERT would imply backfill in migration — reject
    const uncommented = lifeSql.split(/\r?\n/).some((line) => {
      const t = line.trim();
      return !t.startsWith('--') && /^INSERT\s+INTO/i.test(t);
    });
    if (uncommented) die('lifecycle SQL contiene INSERT activo (backfill prohibido en migrate)');
  }
  log('STATIC_SCHEMA_SQL=PASS');
}

function runChecksumOfflineFixtures() {
  log('--- checksum offline fixtures (E.2.1) ---');
  const r = spawnSync(process.execPath, [PREFLIGHT_JS, '--checksum-offline-fixtures'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    env: { ...process.env },
  });
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  if (r.status !== 0) die(`checksum-offline-fixtures exit=${r.status}`);
  log('CHECKSUM_OFFLINE_FIXTURES=PASS');
}

async function loadPrismaIsolated(itUrl) {
  delete process.env.DATABASE_URL;
  process.env.DOTENV_CONFIG_PATH = path.join(REPO_ROOT, '.env.prisma-disabled-by-e24-post-audit');
  const { PrismaClient } = await import('@prisma/client');
  delete process.env.DATABASE_URL;
  return new PrismaClient({
    datasources: { db: { url: itUrl } },
    log: ['error'],
  });
}

function qCount(rows) {
  return Number(rows?.[0]?.c ?? rows?.[0]?.count ?? 0);
}

async function runLiveAudit() {
  assertExpectedHead();
  const raw = readExplicitEnv(URL_ENV);
  if (!raw) die(`Falta ${URL_ENV}`);
  delete process.env.DATABASE_URL;
  const id = evaluateItUrlFromEnv();
  if (!id.ok) die(id.error || 'identity');
  log(`host=${id.identity.host} database=${id.identity.database} user=${id.identity.user}`);
  log('mode=READ_ONLY live structural + checksums');

  const prisma = await loadPrismaIsolated(raw);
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
        const pendingDirs = EXPECTED_PENDING;
        let stillPending = 0;
        for (const name of pendingDirs) {
          const rows = await tx.$queryRaw`
            SELECT count(*)::int AS c FROM "_prisma_migrations"
            WHERE migration_name = ${name}
              AND finished_at IS NOT NULL AND rolled_back_at IS NULL
          `;
          if (qCount(rows) < 1) stillPending += 1;
        }
        const appliedN = qCount(applied);
        const failedN = qCount(failed);
        log(`applied_ok_unique=${appliedN}`);
        log(`failed_unresolved=${failedN}`);
        log(`pending_expected_still_missing=${stillPending}`);

        // --- FCM family_id column ---
        const famCol = await tx.$queryRaw`
          SELECT data_type, udt_name, is_nullable, column_default
          FROM information_schema.columns
          WHERE table_schema='public' AND table_name='device_tokens' AND column_name='family_id'
        `;
        if (!famCol.length) throw new Error('device_tokens.family_id ausente');
        log(
          `fcm_family_id type=${famCol[0].udt_name} nullable=${famCol[0].is_nullable} default=${famCol[0].column_default ?? 'null'}`,
        );
        if (String(famCol[0].udt_name) !== 'uuid') throw new Error('family_id no uuid');
        if (String(famCol[0].is_nullable) !== 'YES') throw new Error('family_id debe ser NULLABLE (legacy)');

        for (const idx of FCM_INDEXES) {
          const r = await tx.$queryRaw`
            SELECT count(*)::int AS c FROM pg_indexes
            WHERE schemaname='public' AND indexname=${idx}
          `;
          log(`fcm_index ${idx}=${qCount(r)}`);
          if (qCount(r) !== 1) throw new Error(`índice FCM ausente: ${idx}`);
        }

        // --- lifecycle table ---
        const life = await tx.$queryRaw`
          SELECT count(*)::int AS c FROM information_schema.tables
          WHERE table_schema='public' AND table_name='storage_object_lifecycles'
        `;
        if (qCount(life) !== 1) throw new Error('storage_object_lifecycles ausente');
        log('storage_object_lifecycles=1');

        for (const col of LIFE_COLUMNS) {
          const rows = await tx.$queryRaw`
            SELECT udt_name, is_nullable
            FROM information_schema.columns
            WHERE table_schema='public' AND table_name='storage_object_lifecycles'
              AND column_name=${col.name}
          `;
          if (!rows.length) throw new Error(`columna lifecycle ausente: ${col.name}`);
          const udt = String(rows[0].udt_name);
          const nullable = String(rows[0].is_nullable);
          // timestamp(3) aparece como timestamp sin time zone → udt timestamp
          const udtOk =
            udt === col.udt ||
            (col.udt === 'timestamp' && (udt === 'timestamp' || udt === 'timestamptz'));
          if (!udtOk) throw new Error(`udt ${col.name}=${udt}≠${col.udt}`);
          if (nullable !== col.nullable) throw new Error(`nullability ${col.name}`);
          log(`life_col ${col.name}=OK`);
        }

        for (const idx of LIFE_INDEXES) {
          const r = await tx.$queryRaw`
            SELECT count(*)::int AS c FROM pg_indexes
            WHERE schemaname='public' AND indexname=${idx}
          `;
          log(`life_index ${idx}=${qCount(r)}`);
          if (qCount(r) !== 1) throw new Error(`índice lifecycle ausente: ${idx}`);
        }

        const pkey = await tx.$queryRaw`
          SELECT count(*)::int AS c FROM information_schema.table_constraints
          WHERE table_schema='public' AND table_name='storage_object_lifecycles'
            AND constraint_type='PRIMARY KEY'
            AND constraint_name='storage_object_lifecycles_pkey'
        `;
        if (qCount(pkey) !== 1) throw new Error('PK lifecycle ausente');
        log('life_pkey=1');

        // enums
        const lifeEnums = await tx.$queryRaw`
          SELECT e.enumlabel AS label
          FROM pg_enum e JOIN pg_type t ON e.enumtypid = t.oid
          WHERE t.typname = 'StorageObjectLifecycleStatus'
          ORDER BY e.enumsortorder
        `;
        const lifeLabels = lifeEnums.map((r) => String(r.label));
        log(`life_enum_labels=${lifeLabels.join(',')}`);
        for (const lab of LIFE_ENUM_LABELS) {
          if (!lifeLabels.includes(lab)) throw new Error(`enum lifecycle falta ${lab}`);
        }

        const jobEnums = await tx.$queryRaw`
          SELECT e.enumlabel AS label
          FROM pg_enum e JOIN pg_type t ON e.enumtypid = t.oid
          WHERE t.typname = 'StorageDeletionJobStatus'
          ORDER BY e.enumsortorder
        `;
        const jobLabels = jobEnums.map((r) => String(r.label));
        log(`job_enum_labels=${jobLabels.join(',')}`);
        for (const lab of JOB_STATUS_LABELS) {
          if (!jobLabels.includes(lab)) throw new Error(`StorageDeletionJobStatus falta ${lab}`);
        }

        // Aggregate-only (no PII): FCM legacy null family_id; lifecycle empty until backfill
        const tok = await tx.$queryRaw`
          SELECT count(*)::int AS c,
                 count(*) FILTER (WHERE family_id IS NULL)::int AS null_family,
                 count(*) FILTER (WHERE family_id IS NOT NULL)::int AS with_family
          FROM device_tokens
        `;
        log(
          `device_tokens_total=${tok[0].c} family_id_null=${tok[0].null_family} family_id_set=${tok[0].with_family}`,
        );
        log(
          'INTERPRET: family_id_null=legacy pre-binding esperado post-migrate sin rebind; no es fallo estructural.',
        );

        const lifeRows = await tx.$queryRaw`
          SELECT count(*)::int AS c FROM storage_object_lifecycles
        `;
        const lifeN = qCount(lifeRows);
        log(`storage_object_lifecycles_rows=${lifeN}`);
        log(
          'INTERPRET: rows=0 esperado si backfill NO ejecutado; rows>0 no implica PII (object_key técnico).',
        );

        const jobHist = await tx.$queryRaw`
          SELECT status::text AS status, count(*)::int AS c
          FROM storage_deletion_jobs
          GROUP BY status
          ORDER BY status
        `;
        for (const row of jobHist) {
          log(`storage_deletion_jobs status=${row.status} count=${row.c}`);
        }
        if (!jobHist.length) log('storage_deletion_jobs status=(empty table)');

        // Unexpected: no DROP leftovers / duplicate unexpected tables named like lifecycle
        const unexpected = await tx.$queryRaw`
          SELECT table_name FROM information_schema.tables
          WHERE table_schema='public'
            AND table_name LIKE 'storage_object_lifecycle%'
            AND table_name <> 'storage_object_lifecycles'
        `;
        if (unexpected.length) throw new Error('tablas lifecycle inesperadas');

        // Checksums de las 60 aplicadas
        const local = listLocalMigrations();
        const remoteRows = await tx.$queryRaw`
          SELECT migration_name, checksum, finished_at, rolled_back_at
          FROM "_prisma_migrations"
          WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
          ORDER BY migration_name
        `;
        // unique by name (last successful)
        const byName = new Map();
        for (const r of remoteRows) {
          byName.set(String(r.migration_name), r);
        }
        let checksumChecked = 0;
        let checksumUnexplained = 0;
        const kindCounts = new Map();
        for (const [name, row] of byName) {
          const meta = local.get(name);
          if (!meta) {
            log(`checksum_skip=missing_local name=${name}`);
            continue;
          }
          const remote = String(row.checksum || '').trim().toLowerCase();
          const classification = classifyRemoteChecksum(remote, meta);
          checksumChecked += 1;
          kindCounts.set(classification.kind, (kindCounts.get(classification.kind) || 0) + 1);
          if (!classification.explained) {
            checksumUnexplained += 1;
            log(`checksum_UNEXPLAINED name=${name} kind=${classification.kind}`);
          }
        }
        log(`checksum_checked=${checksumChecked}`);
        log(`checksum_unexplained=${checksumUnexplained}`);
        for (const [kind, n] of [...kindCounts.entries()].sort()) {
          log(`checksum_kind_count ${kind}=${n}`);
        }

        const structuralOk =
          appliedN === EXPECTED_APPLIED_AFTER &&
          failedN === 0 &&
          stillPending === 0 &&
          checksumUnexplained === 0 &&
          checksumChecked >= EXPECTED_APPLIED_AFTER;

        log(`VERDICT=${structuralOk ? 'POST_AUDIT_PASS' : 'POST_AUDIT_FAIL'}`);
        log('PRESERVATION_NOTE=agregados RO + TOC dump pre-migrate; no afirmar preservación bit-a-bit sin restore/diff completo.');
        log('BACKFILL=NOT_EXECUTED (lifecycle rows pueden ser 0)');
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

function runOffline() {
  log('mode=offline (sin PostgreSQL)');
  log(`expected_head=${EXPECTED_HEAD}`);
  log(`expected_applied_after=${EXPECTED_APPLIED_AFTER}`);
  assertExpectedHead();
  const manPath = path.join(CLOSED_BACKUP.dir, 'MANIFEST.json');
  const man = assertBackupManifestValid(manPath, {
    expectedSha256: CLOSED_BACKUP.sha256,
    expectedBytes: CLOSED_BACKUP.bytes,
  });
  log(`MANIFEST_OK sha=${man.liveSha.slice(0, 12)} bytes=${man.liveBytes}`);
  inventoryDumpOffline(CLOSED_BACKUP.dir);
  assertStaticSchemaSqlAlignment();
  runChecksumOfflineFixtures();
  log('account_deletion_tests=11 inventariados en docs (no ejecutados)');
  log('OFFLINE_POST_AUDIT=PASS');
  process.exit(0);
}

const args = new Set(process.argv.slice(2));
if (args.has('--offline')) runOffline();
else if (args.has('--live')) {
  runLiveAudit().catch((e) => die(redactError(e)));
} else {
  die('Use --offline o --live');
}
