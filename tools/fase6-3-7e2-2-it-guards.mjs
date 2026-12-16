#!/usr/bin/env node
/**
 * Fase 6.3.7E.2.2 — Guards compartidos IT (sin secretos).
 * Usado por backup / migrate / postvalidate / offline-validation.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AUTHORIZED_IT_DATABASE,
  PINNED_IT_HOST,
  PINNED_IT_USER,
  isAuthorizedIntegrationTarget,
  isBlockedProductionLikeHost,
  isLegacyCompromisedItUser,
  parseDatabaseUrl,
} from './db-url-identity.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..');

export const URL_ENV = 'DRINKQUEST_TEST_DATABASE_URL';
/** Autoriza pg_dump IT (lectura masiva / respaldo). NO autoriza migrate. */
export const BACKUP_AUTH_ENV = 'DRINKQUEST_IT_BACKUP_AUTHORIZED';
/** Autoriza migrate deploy IT. NO autoriza dump. */
export const WRITE_AUTH_ENV = 'DRINKQUEST_IT_WRITE_AUTHORIZED';
export const MIGRATE_PROFILE_ENV = 'DRINKQUEST_IT_MIGRATE_PROFILE';

/** Perfiles fijos migrate/postvalidate (no auto-detectan estado PG). */
export const MIGRATE_PROFILES = Object.freeze({
  E2: Object.freeze({
    id: 'E2',
    expectedHead: 'ce78b797970aedd85980c1366f9e29a11d094631',
    expectedPending: Object.freeze([
      '20261207200000_device_token_session_family',
      '20261208120000_storage_object_lifecycle_r2',
    ]),
    expectedAppliedBefore: 58,
    expectedAppliedAfter: 60,
    structural: 'e2_fcm_lifecycle',
  }),
  E9: Object.freeze({
    id: 'E9',
    /** HEAD autorizado E.9.6 — se fija vía DRINKQUEST_IT_EXPECTED_HEAD o param del runner. */
    expectedHead: null,
    expectedPending: Object.freeze([
      '20261216120000_e93_commercial_policies',
      '20261216140000_e94_trial_eligibility',
    ]),
    expectedAppliedBefore: 60,
    expectedAppliedAfter: 62,
    structural: 'e9_commercial',
  }),
});

/** Compat E.2.2 histórico = perfil E2. */
export const EXPECTED_HEAD = MIGRATE_PROFILES.E2.expectedHead;
export const EXPECTED_PENDING = MIGRATE_PROFILES.E2.expectedPending;
export const EXPECTED_APPLIED_BEFORE = MIGRATE_PROFILES.E2.expectedAppliedBefore;
export const EXPECTED_APPLIED_AFTER = MIGRATE_PROFILES.E2.expectedAppliedAfter;
export const PINNED_PORT = '5432';

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {typeof MIGRATE_PROFILES.E2}
 */
export function resolveMigrateProfile(env = process.env) {
  const raw = String(env[MIGRATE_PROFILE_ENV] || 'E2')
    .trim()
    .toUpperCase();
  if (raw !== 'E2' && raw !== 'E9') {
    throw new Error(`migrate_profile_rejected value=${raw} allow=E2,E9`);
  }
  return MIGRATE_PROFILES[raw];
}

/** HEAD efectivo: perfil E2 fijo; E9 exige DRINKQUEST_IT_EXPECTED_HEAD o override. */
export function resolveExpectedHead(profile = resolveMigrateProfile(), env = process.env) {
  const override = readExplicitEnv('DRINKQUEST_IT_EXPECTED_HEAD');
  if (override) {
    if (!/^[0-9a-f]{40}$/i.test(override)) {
      throw new Error('DRINKQUEST_IT_EXPECTED_HEAD_shape');
    }
    return override.toLowerCase();
  }
  if (profile.expectedHead) return profile.expectedHead;
  throw new Error(
    `expected_head_required profile=${profile.id} set=DRINKQUEST_IT_EXPECTED_HEAD`,
  );
}

export function info(msg) {
  console.log(`[e2.2-it-guards] ${msg}`);
}

export function fail(msg, code = 1) {
  console.error(`[e2.2-it-guards] FAIL: ${msg}`);
  process.exit(code);
}

export function readExplicitEnv(name) {
  const v = process.env[name];
  if (v == null || String(v).trim() === '') return null;
  return String(v).trim();
}

export function parseUrlIdentityFull(raw) {
  const identity = parseDatabaseUrl(raw);
  if (!identity.ok) return { ok: false, error: identity.error || 'invalid' };
  let user = '';
  let sslmode = '';
  let passwordPresent = false;
  try {
    const normalized = raw.replace(/^postgresql:/i, 'http:').replace(/^postgres:/i, 'http:');
    const u = new URL(normalized);
    user = decodeURIComponent(u.username || '');
    passwordPresent = Boolean(u.password);
    sslmode = (u.searchParams.get('sslmode') || '').toLowerCase();
  } catch {
    return { ok: false, error: 'invalid' };
  }
  return {
    ok: true,
    host: identity.host,
    port: identity.port || PINNED_PORT,
    database: identity.database,
    user,
    sslmode,
    passwordPresent,
  };
}

export function assertTls(identity) {
  if (!identity.sslmode || identity.sslmode === 'disable' || identity.sslmode === 'allow') {
    throw new Error(
      `TLS insuficiente (sslmode=${identity.sslmode || 'ausente'}). Use sslmode=require|verify-full.`,
    );
  }
}

export function assertNotProduction(identity) {
  if (isBlockedProductionLikeHost(identity.host)) {
    throw new Error(`Host productivo bloqueado: ${identity.host}`);
  }
  if (String(identity.database || '').toLowerCase() === 'drinkquest') {
    throw new Error('Database productiva rechazada: drinkquest');
  }
  if (String(identity.database || '').includes('drinkquest-db')) {
    throw new Error('Database productiva rechazada');
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('NODE_ENV=production');
  }
}

export function assertPinnedIt(identity) {
  if (!isAuthorizedIntegrationTarget(identity)) {
    throw new Error(
      `IT no pinneada host=${identity.host} db=${identity.database} (esperado ${PINNED_IT_HOST}/${AUTHORIZED_IT_DATABASE})`,
    );
  }
  if (isLegacyCompromisedItUser(identity.user)) {
    throw new Error(
      `pg_user_legacy_compromised_rejected user=${identity.user} use=${PINNED_IT_USER}`,
    );
  }
  if (identity.user !== PINNED_IT_USER) {
    throw new Error(`user=${identity.user} ≠ ${PINNED_IT_USER}`);
  }
  if (String(identity.port || PINNED_PORT) !== PINNED_PORT) {
    throw new Error(`port=${identity.port} ≠ ${PINNED_PORT}`);
  }
}

export function evaluateItUrlFromEnv() {
  const raw = readExplicitEnv(URL_ENV);
  if (!raw) return { ok: false, error: `Falta ${URL_ENV}` };
  const identity = parseUrlIdentityFull(raw);
  if (!identity.ok) return { ok: false, error: 'URL inválida' };
  try {
    assertTls(identity);
    assertNotProduction(identity);
    assertPinnedIt(identity);
  } catch (e) {
    return { ok: false, identity, error: e instanceof Error ? e.message : String(e) };
  }
  return { ok: true, identity };
}

export function getGitHead() {
  return execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  }).trim();
}

export function assertExpectedHead(actual = getGitHead(), expected = null) {
  const want = expected || resolveExpectedHead(resolveMigrateProfile());
  if (String(actual).toLowerCase() !== String(want).toLowerCase()) {
    throw new Error(`HEAD=${actual} ≠ esperado ${want}`);
  }
}

export function sha256File(filePath) {
  const buf = fs.readFileSync(filePath);
  return createHash('sha256').update(buf).digest('hex');
}

export function migrationSqlPath(name) {
  return path.join(REPO_ROOT, 'prisma', 'migrations', name, 'migration.sql');
}

export function assertPendingMigrationFilesPresent(pending = null) {
  const list = pending || resolveMigrateProfile().expectedPending;
  for (const name of list) {
    const p = migrationSqlPath(name);
    if (!fs.existsSync(p)) throw new Error(`Falta migration.sql: ${name}`);
  }
}

export function assertNoMigrationDriftVsHead(pending = null) {
  const list = pending || resolveMigrateProfile().expectedPending;
  for (const name of list) {
    const rel = `prisma/migrations/${name}/migration.sql`;
    const wt = fs.readFileSync(path.join(REPO_ROOT, rel));
    let git;
    try {
      git = execFileSync('git', ['cat-file', '-p', `HEAD:${rel}`], {
        cwd: REPO_ROOT,
        maxBuffer: 8 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      throw new Error(`Sin blob HEAD para ${rel}`);
    }
    if (Buffer.compare(wt, git) !== 0) {
      throw new Error(`Drift WT≠HEAD en ${name}`);
    }
  }
}

export function assertBackupAuthorized() {
  if (readExplicitEnv(BACKUP_AUTH_ENV) !== '1') {
    throw new Error(
      `Falta ${BACKUP_AUTH_ENV}=1 (autorización explícita de respaldo IT). ${WRITE_AUTH_ENV} no sustituye.`,
    );
  }
}

export function assertWriteAuthorized() {
  if (readExplicitEnv(WRITE_AUTH_ENV) !== '1') {
    throw new Error(
      `Falta ${WRITE_AUTH_ENV}=1 (autorización explícita de escritura/migrate IT). ${BACKUP_AUTH_ENV} no sustituye.`,
    );
  }
}

export function clearCredentialEnv() {
  delete process.env.DATABASE_URL;
  delete process.env.DRINKQUEST_TEST_DATABASE_URL;
  delete process.env.PGPASSWORD;
  delete process.env.PGUSER;
  delete process.env.PGHOST;
  delete process.env.PGDATABASE;
  delete process.env.PGPORT;
  delete process.env.DRINKQUEST_IT_BACKUP_AUTHORIZED;
  delete process.env.DRINKQUEST_IT_WRITE_AUTHORIZED;
}

/** Respaldo E.2.2 cerrado (validado por propietario). */
export const CLOSED_BACKUP = {
  dir: 'C:\\Users\\Beto\\Documents\\vesper\\backups\\fase6-3-7e2-2-pg-it-20261208-133145',
  dumpFile: 'drinkquest_integration_test.pgdump',
  bytes: 246076,
  sha256: 'e50ba6e0f9ef83fbccf54930648691cc20e5cae61b9748d93313ef6ca84995bc',
  pgRestoreListLines: 536,
};

/**
 * Revalida MANIFEST.json + SHA del dump en disco.
 * @param {string} manifestPath
 * @param {{ expectedSha256?: string, expectedBytes?: number }} [opts]
 */
export function assertBackupManifestValid(manifestPath, opts = {}) {
  if (!manifestPath || !fs.existsSync(manifestPath)) {
    throw new Error(`MANIFEST ausente: ${manifestPath}`);
  }
  const man = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!man.ok) throw new Error('MANIFEST.ok≠true');
  if (!man.sha256 || !/^[0-9a-f]{64}$/i.test(String(man.sha256))) {
    throw new Error('MANIFEST.sha256 inválido');
  }
  if (!man.bytes || man.bytes < 64) throw new Error('MANIFEST.bytes inválido');
  if (opts.expectedSha256 && String(man.sha256).toLowerCase() !== opts.expectedSha256.toLowerCase()) {
    throw new Error('MANIFEST sha256 ≠ esperado (respaldo alterado o incorrecto)');
  }
  if (opts.expectedBytes != null && Number(man.bytes) !== Number(opts.expectedBytes)) {
    throw new Error('MANIFEST bytes ≠ esperado');
  }
  const dumpPath = path.join(path.dirname(manifestPath), man.dumpFile || CLOSED_BACKUP.dumpFile);
  if (!fs.existsSync(dumpPath)) throw new Error(`dump ausente: ${dumpPath}`);
  const liveSha = sha256File(dumpPath);
  if (liveSha.toLowerCase() !== String(man.sha256).toLowerCase()) {
    throw new Error('SHA-256 del dump en disco ≠ MANIFEST (integridad rota)');
  }
  const liveBytes = fs.statSync(dumpPath).size;
  if (liveBytes !== Number(man.bytes)) {
    throw new Error('bytes del dump ≠ MANIFEST');
  }
  return { man, dumpPath, liveSha, liveBytes };
}

export function redactError(err) {
  const msg = err instanceof Error ? err.message : String(err);
  return msg
    .replace(/postgresql:\/\/[^@\s]+@/gi, 'postgresql://***@')
    .replace(/postgres:\/\/[^@\s]+@/gi, 'postgres://***@')
    .replace(/:[^:@\/\s]+@/g, ':***@')
    .replace(/PGPASSWORD=\S+/gi, 'PGPASSWORD=***');
}

/** Análisis estático de las migraciones pendientes del perfil activo (sin DB). */
export function analyzePendingMigrationSql(pending = null) {
  const list = pending || resolveMigrateProfile().expectedPending;
  const reports = [];
  for (const name of list) {
    const sql = fs.readFileSync(migrationSqlPath(name), 'utf8');
    const lower = sql.toLowerCase();
    const destructive =
      /\bdrop\s+(table|column|index|type|schema)\b/i.test(sql) ||
      /\btruncate\b/i.test(sql) ||
      /\bdelete\s+from\b/i.test(sql);
    const hasUncommentedInsert = sql.split(/\r?\n/).some((line) => {
      const t = line.trim();
      if (t.startsWith('--')) return false;
      return /^INSERT\s+INTO\b/i.test(t);
    });
    reports.push({
      name,
      bytes: Buffer.byteLength(sql, 'utf8'),
      additiveHints: {
        addColumn: /add column/i.test(sql),
        createIndex: /create index/i.test(sql),
        createTable: /create table/i.test(sql),
        createType: /create type/i.test(sql),
        alterTypeAddValue: /alter type[\s\S]*add value/i.test(sql),
      },
      destructive,
      hasUncommentedInsert,
      mentionsBackfillComment: /backfill/i.test(sql),
      ifNotExists: /if not exists/i.test(sql),
      expandOnlyLikely:
        !destructive &&
        (/add column/i.test(sql) ||
          /create table/i.test(sql) ||
          /create type/i.test(sql) ||
          /create index/i.test(sql) ||
          /alter column[\s\S]*drop not null/i.test(sql)),
    });
    void lower;
  }
  return reports;
}

/** Respaldo E.9.6 cerrado (validado por propietario 2026-12-16). */
export const CLOSED_BACKUP_E9 = Object.freeze({
  dir: 'C:\\Users\\Beto\\Documents\\vesper\\backups\\fase6-3-7e9-6-pg-it-20261216-124627',
  dumpFile: 'drinkquest_integration_test.pgdump',
  bytes: 261952,
  sha256: '1fe0ab99ada181e823056b02bc7ee03e48035572115bfae7443cf3dde1652cba',
  pgRestoreListLines: 545,
});
