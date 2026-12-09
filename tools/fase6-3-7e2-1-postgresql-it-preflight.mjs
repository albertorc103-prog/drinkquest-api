#!/usr/bin/env node
/**
 * Fase 6.3.7E.2.1 — Preflight PostgreSQL IT (SOLO LECTURA).
 *
 * Requiere en el proceso (NO lee .env ni DATABASE_URL para conectar):
 *   DRINKQUEST_TEST_DATABASE_URL  (External + sslmode=require|verify-full)
 *
 * Identidad pinneada (tools/db-url-identity.mjs):
 *   host     dpg-dc70vra9lscs73br5j0g-a.ohio-postgres.render.com
 *   database drinkquest_integration_test
 *   user     drinkquest_test
 *
 * Uso:
 *   node tools/fase6-3-7e2-1-postgresql-it-preflight.mjs --self-test
 *   node tools/fase6-3-7e2-1-postgresql-it-preflight.mjs --identity-preview
 *   node tools/fase6-3-7e2-1-postgresql-it-preflight.mjs --offline-synthetic-flow
 *   node tools/fase6-3-7e2-1-postgresql-it-preflight.mjs
 *
 * --identity-preview: valida URL en env (TLS + pin IT + anti-prod) SIN conectar.
 * --offline-synthetic-flow: acepta IT / rechaza prod con URLs sintéticas (sin red).
 * --checksum-offline-fixtures: pruebas LF/CRLF/trailing-CRLF/BOM/SQL alterado (sin red).
 * --baseline-diff-offline: compara blobs HEAD vs 01f49e0 (sin red).
 *
 * PrismaClient se importa de forma diferida (evita que @prisma/client recargue .env
 * y reponga DATABASE_URL antes de identity-preview / guards).
 *
 * No ejecuta migrate / backfill / DDL / DML de escritura.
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
  parseDatabaseUrl,
} from './db-url-identity.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const migrationsRoot = path.join(repoRoot, 'prisma', 'migrations');
const STATEMENT_TIMEOUT_MS = 15_000;

const URL_ENV = 'DRINKQUEST_TEST_DATABASE_URL';

/** Baseline cerrado en Fase 6.2 sobre esta misma instancia. */
const EXPECTED_APPLIED_BASELINE = 58;

/** Migraciones nuevas del hardening — deben estar pendientes en IT. */
const EXPECTED_PENDING = [
  '20261207200000_device_token_session_family',
  '20261208120000_storage_object_lifecycle_r2',
];

/** Baseline pre-hardening (prod release) — solo lectura offline. */
const PRE_HARDENING_BASELINE = '01f49e0bd0ef35ecd242eb2f29e924e0ce65ba38';

const BLOCKED_DB_NAMES = new Set([
  'drinkquest',
  'drinkquest-db',
  'drinkquest_db',
  'drinkquest_prod',
  'drinkquest-production',
]);

/** Clasificaciones aceptables para IT (EOL / BOM) vs contenido real. */
const EXPLAINED_MATCH_KINDS = new Set([
  'MATCH_GIT_BLOB',
  'MATCH_WT',
  'MATCH_LF',
  'MATCH_CRLF_FROM_GIT',
  'MATCH_CRLF_FROM_LF',
  'MATCH_TRAILING_CRLF',
  'MATCH_BOM_GIT',
  'MATCH_GIT_STRIP_BOM',
  'MATCH_LF_STRIP_BOM',
  'MATCH_CRLF_STRIP_BOM',
]);

const FULL_SHA256_RE = /^[0-9a-f]{64}$/i;

function fail(msg, code = 1) {
  console.error(`[e2.1-it-preflight] FAIL: ${msg}`);
  process.exit(code);
}

function info(msg) {
  console.log(`[e2.1-it-preflight] ${msg}`);
}

function reject(msg) {
  throw new Error(msg);
}

function readExplicitEnv(name) {
  const v = process.env[name];
  if (v == null || String(v).trim() === '') return null;
  return String(v).trim();
}

function parseUrlIdentity(raw) {
  const identity = parseDatabaseUrl(raw);
  if (!identity.ok) return { ok: false, error: identity.error || 'invalid' };
  let user = '';
  let sslmode = '';
  try {
    const normalized = raw.replace(/^postgresql:/i, 'http:').replace(/^postgres:/i, 'http:');
    const u = new URL(normalized);
    user = decodeURIComponent(u.username || '');
    sslmode = (u.searchParams.get('sslmode') || '').toLowerCase();
  } catch {
    return { ok: false, error: 'invalid' };
  }
  return {
    ok: true,
    host: identity.host,
    port: identity.port,
    database: identity.database,
    user,
    sslmode,
  };
}

function assertTls(identity) {
  if (!identity.sslmode || identity.sslmode === 'disable' || identity.sslmode === 'allow') {
    reject(
      `TLS insuficiente (sslmode=${identity.sslmode || 'ausente'}). Use sslmode=require o verify-full.`,
    );
  }
}

function assertNotProduction(identity) {
  if (isBlockedProductionLikeHost(identity.host)) {
    reject(`Host con patrón de producción bloqueado: ${identity.host}`);
  }
  if (identity.host.includes('drinkquest-db')) {
    reject('Host contiene drinkquest-db — producción rechazada.');
  }
  const db = String(identity.database || '').toLowerCase();
  if (BLOCKED_DB_NAMES.has(db)) {
    reject(`Database productiva/bloqueada: ${identity.database}`);
  }
  if (db === 'drinkquest' || /^drinkquest[_-]?(prod|production)$/i.test(db)) {
    reject(`Database productiva rechazada: ${identity.database}`);
  }
  if (process.env.NODE_ENV === 'production') {
    reject('NODE_ENV=production — abortado.');
  }
}

function assertPinnedIt(identity) {
  if (!isAuthorizedIntegrationTarget(identity)) {
    reject(
      `Instancia no autorizada (host=${identity.host} database=${identity.database}). Esperado host=${PINNED_IT_HOST} database=${AUTHORIZED_IT_DATABASE}.`,
    );
  }
  if (identity.user !== PINNED_IT_USER) {
    reject(`Usuario URL=${identity.user || '(vacío)'} ≠ esperado ${PINNED_IT_USER}.`);
  }
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function normalizeLf(buf) {
  const text = buf.toString('utf8').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  return Buffer.from(text, 'utf8');
}

function normalizeCrlf(buf) {
  const lf = normalizeLf(buf).toString('utf8');
  return Buffer.from(lf.replace(/\n/g, '\r\n'), 'utf8');
}

function stripBom(buf) {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.subarray(3);
  }
  return buf;
}

function addBom(buf) {
  return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), stripBom(buf)]);
}

/**
 * Variante E.2.1c/d: blob Git canónico (LF) con únicamente el newline final como CRLF.
 * Requiere que el canónico termine en LF simple.
 */
function trailingCrlfFromCanonical(gitBuf) {
  if (!gitBuf || gitBuf.length === 0) return null;
  const lf = normalizeLf(gitBuf);
  const text = lf.toString('utf8');
  if (!text.endsWith('\n') || text.endsWith('\r\n')) return null;
  return Buffer.from(`${text.slice(0, -1)}\r\n`, 'utf8');
}

function shortHash(hex) {
  return String(hex || '').slice(0, 12);
}

function buffersLfEquivalent(a, b) {
  if (!a || !b) return false;
  return Buffer.compare(normalizeLf(stripBom(a)), normalizeLf(stripBom(b))) === 0;
}

/**
 * Variantes de representación (Prisma hashea el archivo tal cual lo lee del disco
 * en migrate deploy). En IT (Fase 6.2 desde Windows) es frecuente checksum CRLF;
 * en prod (Linux/Render) suele ser LF = git blob.
 */
function buildChecksumVariants(wtBuf, gitBuf) {
  const wt = wtBuf || Buffer.alloc(0);
  const git = gitBuf || null;
  const lfFromWt = normalizeLf(wt);
  const crlfFromWt = normalizeCrlf(wt);
  const gitLf = git ? normalizeLf(git) : null;
  const crlfFromGit = git ? normalizeCrlf(git) : null;
  const trailing = git ? trailingCrlfFromCanonical(git) : null;
  const bomGit = gitLf ? addBom(gitLf) : null;

  const wtSqlEquivalentToGit = git ? buffersLfEquivalent(wt, git) : false;

  const variants = {
    git: git ? sha256(git) : null,
    wt: sha256(wt),
    lf: sha256(lfFromWt),
    crlf: sha256(crlfFromWt),
    crlfFromGit: crlfFromGit ? sha256(crlfFromGit) : null,
    trailingCrlfFromGit: trailing ? sha256(trailing) : null,
    bomGit: bomGit ? sha256(bomGit) : null,
    gitStripBom: git ? sha256(stripBom(git)) : null,
    lfStripBom: sha256(stripBom(lfFromWt)),
    crlfStripBom: sha256(stripBom(crlfFromWt)),
  };

  return {
    variants,
    wtSqlEquivalentToGit,
    wtHasCr: wt.includes(0x0d),
    wtHasBom: wt.length >= 3 && wt[0] === 0xef && wt[1] === 0xbb && wt[2] === 0xbf,
    gitBytes: git ? git.length : null,
    wtBytes: wt.length,
    lfBytes: lfFromWt.length,
    crlfBytes: crlfFromWt.length,
    gitEqLf: gitLf ? Buffer.compare(normalizeLf(git), gitLf) === 0 : null,
  };
}

/**
 * Clasifica checksum remoto vs variantes locales.
 * Comparación siempre SHA-256 completo (64 hex). Sin allowlists ni prefijos.
 * MATCH_WT / variantes derivadas del WT solo si el SQL LF(+strip BOM) ≡ Git.
 */
/** Exportado para reutilización E.2.4 (post-audit checksums). */
export function classifyRemoteChecksum(remoteChecksum, meta) {
  const remote = String(remoteChecksum || '').trim().toLowerCase();
  if (!remote) return { kind: 'MISSING_REMOTE', explained: false };
  if (!FULL_SHA256_RE.test(remote)) {
    return { kind: 'INVALID_REMOTE_CHECKSUM', explained: false };
  }
  const v = meta.variants;
  const wtOk = meta.wtSqlEquivalentToGit === true;

  /** @type {Array<[string, string|null|undefined]>} */
  const trials = [
    ['MATCH_GIT_BLOB', v.git],
    ['MATCH_TRAILING_CRLF', v.trailingCrlfFromGit],
    ['MATCH_CRLF_FROM_GIT', v.crlfFromGit],
    ['MATCH_BOM_GIT', v.bomGit],
    ['MATCH_GIT_STRIP_BOM', v.gitStripBom],
  ];

  if (wtOk) {
    trials.push(
      ['MATCH_WT', v.wt],
      ['MATCH_LF', v.lf],
      ['MATCH_CRLF_FROM_LF', v.crlf],
      ['MATCH_LF_STRIP_BOM', v.lfStripBom],
      ['MATCH_CRLF_STRIP_BOM', v.crlfStripBom],
    );
  }

  for (const [kind, hash] of trials) {
    if (hash && hash.toLowerCase() === remote) {
      return { kind, explained: EXPLAINED_MATCH_KINDS.has(kind) };
    }
  }

  // WT hash coincide pero SQL ≠ Git → drift real, no explicación EOL.
  if (!wtOk && v.wt && v.wt.toLowerCase() === remote) {
    return { kind: 'UNEXPLAINED_WT_CONTENT_DRIFT', explained: false };
  }

  return { kind: 'UNEXPLAINED_CONTENT_DIFF', explained: false };
}

/**
 * Carga diferida de PrismaClient sin dejar DATABASE_URL de .env como fallback.
 */
async function loadPrismaClientIsolated() {
  const hadDbUrl = Object.prototype.hasOwnProperty.call(process.env, 'DATABASE_URL');
  const previousDbUrl = process.env.DATABASE_URL;
  // Evitar que dotenv de @prisma/client reinyecte una URL (posiblemente prod) en el proceso.
  delete process.env.DATABASE_URL;
  // Desviar dotenv a un path inexistente si el paquete respeta DOTENV_CONFIG_PATH.
  const prevDotenvPath = process.env.DOTENV_CONFIG_PATH;
  process.env.DOTENV_CONFIG_PATH = path.join(repoRoot, '.env.prisma-disabled-by-e21-preflight');

  try {
    const mod = await import('@prisma/client');
    // Si el import repuso DATABASE_URL desde .env, eliminarla de nuevo.
    if (Object.prototype.hasOwnProperty.call(process.env, 'DATABASE_URL')) {
      info(
        'AVISO: @prisma/client intentó cargar DATABASE_URL desde entorno/.env — eliminada del proceso (no se imprime). Conexión solo vía DRINKQUEST_TEST_DATABASE_URL.',
      );
      delete process.env.DATABASE_URL;
    }
    return mod.PrismaClient;
  } finally {
    if (prevDotenvPath === undefined) delete process.env.DOTENV_CONFIG_PATH;
    else process.env.DOTENV_CONFIG_PATH = prevDotenvPath;
    // No restaurar DATABASE_URL previa (podría ser productiva); queda ausente a propósito.
    void hadDbUrl;
    void previousDbUrl;
  }
}

/** Exportado para reutilización E.2.4 (post-audit checksums). */
export function listLocalMigrations() {
  const dirs = fs
    .readdirSync(migrationsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  const map = new Map();
  let crlfWorkingTree = 0;
  let bomWorkingTree = 0;
  for (const name of dirs) {
    const rel = path.posix.join('prisma/migrations', name, 'migration.sql');
    const sqlPath = path.join(migrationsRoot, name, 'migration.sql');
    if (!fs.existsSync(sqlPath)) continue;
    const wt = fs.readFileSync(sqlPath);
    let gitBuf = null;
    try {
      gitBuf = execFileSync('git', ['cat-file', '-p', `HEAD:${rel}`], {
        cwd: repoRoot,
        maxBuffer: 8 * 1024 * 1024,
      });
    } catch {
      gitBuf = null;
    }
    const built = buildChecksumVariants(wt, gitBuf);
    if (built.wtHasCr) crlfWorkingTree += 1;
    if (built.wtHasBom) bomWorkingTree += 1;
    map.set(name, {
      // Compat: "canonical" sigue siendo git-blob (prod-like); IT puede diferir solo en EOL.
      checksum: built.variants.git || built.variants.lf,
      source: built.variants.git ? 'git-blob' : 'wt-lf-normalized',
      ...built,
    });
  }
  map._meta = { crlfWorkingTree, bomWorkingTree, total: map.size };
  return map;
}

function compareBaselineOffline() {
  info(`--- baseline-diff-offline vs ${PRE_HARDENING_BASELINE} ---`);
  const dirs = fs
    .readdirSync(migrationsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  let same = 0;
  let contentDiff = 0;
  let missingInBaseline = 0;
  const diffs = [];
  for (const name of dirs) {
    const rel = `prisma/migrations/${name}/migration.sql`;
    let headBuf;
    try {
      headBuf = execFileSync('git', ['cat-file', '-p', `HEAD:${rel}`], {
        cwd: repoRoot,
        maxBuffer: 8 * 1024 * 1024,
      });
    } catch {
      continue;
    }
    let baseBuf = null;
    try {
      baseBuf = execFileSync('git', ['cat-file', '-p', `${PRE_HARDENING_BASELINE}:${rel}`], {
        cwd: repoRoot,
        maxBuffer: 8 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      missingInBaseline += 1;
      info(`  only_in_head=${name}`);
      continue;
    }
    if (Buffer.compare(normalizeLf(headBuf), normalizeLf(baseBuf)) === 0) {
      same += 1;
    } else {
      contentDiff += 1;
      diffs.push(name);
      info(`  CONTENT_DIFF=${name}`);
    }
  }
  info(`baseline_same_lf=${same}`);
  info(`baseline_content_diff=${contentDiff}`);
  info(`baseline_missing_in_01f49e0=${missingInBaseline}`);
  if (contentDiff > 0) {
    fail(`baseline content diffs=${contentDiff} (no se modifican migraciones; solo reporte)`);
  }
  info('BASELINE_DIFF_OFFLINE=PASS');
  return { same, contentDiff, missingInBaseline, diffs };
}

function runChecksumOfflineFixtures() {
  info('--- checksum-offline-fixtures (sin red) ---');
  let failed = 0;
  const expect = (label, cond) => {
    if (cond) info(`OK ${label}`);
    else {
      failed += 1;
      console.error(`FAIL ${label}`);
    }
  };

  const sql = Buffer.from('-- fixture\nSELECT 1;\n', 'utf8');
  const sqlCrlf = normalizeCrlf(sql);
  const sqlTrailing = trailingCrlfFromCanonical(sql);
  const sqlBom = addBom(sql);
  const sqlAltered = Buffer.from('-- fixture\nSELECT 2;\n', 'utf8');
  const metaLf = buildChecksumVariants(sql, sql);
  expect('LF remote → MATCH_GIT_BLOB', classifyRemoteChecksum(metaLf.variants.git, metaLf).kind === 'MATCH_GIT_BLOB');

  const metaFullCrlf = buildChecksumVariants(sql, sql);
  expect(
    'CRLF completo → MATCH_CRLF_FROM_GIT',
    classifyRemoteChecksum(metaFullCrlf.variants.crlfFromGit, metaFullCrlf).kind ===
      'MATCH_CRLF_FROM_GIT',
  );

  const metaTrail = buildChecksumVariants(sql, sql);
  expect('trailing buffer built', Boolean(sqlTrailing));
  expect(
    'CRLF solo final → MATCH_TRAILING_CRLF',
    classifyRemoteChecksum(sha256(sqlTrailing), metaTrail).kind === 'MATCH_TRAILING_CRLF',
  );
  expect(
    'trailing ≠ git y ≠ crlf uniforme',
    sha256(sqlTrailing) !== metaTrail.variants.git &&
      sha256(sqlTrailing) !== metaTrail.variants.crlfFromGit,
  );

  // WT CRLF uniforme equivalente a Git → MATCH_WT o MATCH_CRLF_*
  const metaCrlfWt = buildChecksumVariants(sqlCrlf, sql);
  expect('CRLF WT sql ≡ git', metaCrlfWt.wtSqlEquivalentToGit === true);
  const classCrlfWt = classifyRemoteChecksum(metaCrlfWt.variants.wt, metaCrlfWt);
  expect(
    'CRLF WT remoto explicado',
    classCrlfWt.explained &&
      (classCrlfWt.kind === 'MATCH_WT' ||
        classCrlfWt.kind === 'MATCH_CRLF_FROM_LF' ||
        classCrlfWt.kind === 'MATCH_CRLF_FROM_GIT'),
  );

  const metaBom = buildChecksumVariants(sql, sql);
  expect(
    'BOM+Git → MATCH_BOM_GIT',
    classifyRemoteChecksum(sha256(sqlBom), metaBom).kind === 'MATCH_BOM_GIT',
  );

  const metaAltGit = buildChecksumVariants(sql, sql);
  expect(
    'SQL alterado → UNEXPLAINED',
    classifyRemoteChecksum(sha256(sqlAltered), metaAltGit).kind === 'UNEXPLAINED_CONTENT_DIFF',
  );

  // Prefijo parcial (12 hex) rechazado
  const partial = metaLf.variants.git.slice(0, 12);
  expect(
    'prefijo parcial rechazado',
    classifyRemoteChecksum(partial, metaLf).kind === 'INVALID_REMOTE_CHECKSUM',
  );

  // WT con SQL distinto: hash WT no debe aceptarse como MATCH_WT
  const metaDrift = buildChecksumVariants(sqlAltered, sql);
  expect('WT drift sql ≡ git? false', metaDrift.wtSqlEquivalentToGit === false);
  const classDrift = classifyRemoteChecksum(metaDrift.variants.wt, metaDrift);
  expect(
    'WT SQL distinto → UNEXPLAINED_WT_CONTENT_DRIFT',
    classDrift.kind === 'UNEXPLAINED_WT_CONTENT_DRIFT' && !classDrift.explained,
  );

  // Tres migraciones reales E.2.1c (trailing CRLF desde blob HEAD)
  for (const name of [
    '20261130120000_user_account_hard_delete',
    '20261130140000_bar_account_hard_delete',
    '20261130160000_commercial_leads',
  ]) {
    const rel = path.posix.join('prisma/migrations', name, 'migration.sql');
    let gitBuf;
    try {
      gitBuf = execFileSync('git', ['cat-file', '-p', `HEAD:${rel}`], {
        cwd: repoRoot,
        maxBuffer: 8 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      failed += 1;
      console.error(`FAIL missing git blob ${name}`);
      continue;
    }
    const meta = buildChecksumVariants(gitBuf, gitBuf);
    const trail = trailingCrlfFromCanonical(gitBuf);
    const h = sha256(trail);
    const c = classifyRemoteChecksum(h, meta);
    expect(`${name} → MATCH_TRAILING_CRLF`, c.kind === 'MATCH_TRAILING_CRLF' && c.explained);
    expect(`${name} full sha 64`, FULL_SHA256_RE.test(h));
  }

  expect(
    'random 64-hex unexplained',
    classifyRemoteChecksum('a'.repeat(64), metaLf).kind === 'UNEXPLAINED_CONTENT_DIFF',
  );

  if (failed > 0) fail(`checksum-offline-fixtures falló (${failed})`);
  info('CHECKSUM_OFFLINE_FIXTURES=PASS');
}

async function runDotenvIsolationOffline() {
  info('--- dotenv-isolation-offline ---');
  delete process.env.DATABASE_URL;
  await loadPrismaClientIsolated();
  if (readExplicitEnv('DATABASE_URL')) {
    fail('DATABASE_URL presente tras loadPrismaClientIsolated (fallback prod inaceptable)');
  }
  info('DOTENV_ISOLATION=PASS');
}

function redactError(err) {
  const msg = err instanceof Error ? err.message : String(err);
  return msg
    .replace(/postgresql:\/\/[^@\s]+@/gi, 'postgresql://***@')
    .replace(/postgres:\/\/[^@\s]+@/gi, 'postgres://***@')
    .replace(/:[^:@\/\s]+@/g, ':***@');
}

function groupMigrationRows(rows) {
  const byName = new Map();
  for (const r of rows) {
    const name = String(r.migration_name);
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push(r);
  }
  return byName;
}

/**
 * Valida identidad de DRINKQUEST_TEST_DATABASE_URL sin conectar a la red.
 * Usado por el loader PowerShell (sin scripts temporales en %TEMP%).
 * @returns {{ ok: boolean, identity?: object, error?: string }}
 */
function evaluateIdentityFromEnv() {
  const rawUrl = readExplicitEnv(URL_ENV);
  if (!rawUrl) {
    return { ok: false, error: `Falta ${URL_ENV}` };
  }
  const identity = parseUrlIdentity(rawUrl);
  if (!identity.ok) {
    return { ok: false, error: 'URL inválida' };
  }
  try {
    assertTls(identity);
    assertNotProduction(identity);
    assertPinnedIt(identity);
  } catch (e) {
    return {
      ok: false,
      identity,
      error: e instanceof Error ? e.message : String(e),
    };
  }
  return { ok: true, identity };
}

function printIdentityPreview(identity, tag = 'e2.1-it-preflight') {
  console.log(`[${tag}] host=${identity.host}`);
  console.log(`[${tag}] port=${identity.port}`);
  console.log(`[${tag}] database=${identity.database}`);
  console.log(`[${tag}] user=${identity.user}`);
  console.log(`[${tag}] sslmode=${identity.sslmode || 'ausente'}`);
  console.log(`[${tag}] expected_host=${PINNED_IT_HOST}`);
  console.log(`[${tag}] expected_database=${AUTHORIZED_IT_DATABASE}`);
  console.log(`[${tag}] expected_user=${PINNED_IT_USER}`);
}

function runIdentityPreview() {
  info('mode=identity-preview (sin conexión)');
  info(`module_dir=${__dirname}`);
  info(`import_db_url_identity=./db-url-identity.mjs (resuelto desde tools/)`);

  const result = evaluateIdentityFromEnv();
  if (!result.identity && !result.ok) {
    fail(result.error || 'identity preview failed');
  }
  if (result.identity) {
    printIdentityPreview(result.identity);
  }
  if (!result.ok) {
    info(`identity_preview=FAIL`);
    fail(result.error || 'identity preview failed', 2);
  }
  info('identity_preview=PASS');
  process.exit(0);
}

/** URLs sintéticas — nunca credenciales reales; no se imprimen completas. */
const SYNTHETIC_IT_URL =
  `postgresql://${PINNED_IT_USER}:synthetic-not-a-secret@${PINNED_IT_HOST}:5432/${AUTHORIZED_IT_DATABASE}?sslmode=require`;
const SYNTHETIC_PROD_URL =
  'postgresql://reader:synthetic-not-a-secret@dpg-drinkquest-db-a.ohio-postgres.render.com:5432/drinkquest?sslmode=require';
const SYNTHETIC_PROD_DB_URL =
  `postgresql://${PINNED_IT_USER}:synthetic-not-a-secret@${PINNED_IT_HOST}:5432/drinkquest?sslmode=require`;
const SYNTHETIC_NO_TLS_URL =
  `postgresql://${PINNED_IT_USER}:synthetic-not-a-secret@${PINNED_IT_HOST}:5432/${AUTHORIZED_IT_DATABASE}`;

function withSyntheticUrl(url, fn) {
  const prev = process.env[URL_ENV];
  process.env[URL_ENV] = url;
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env[URL_ENV];
    else process.env[URL_ENV] = prev;
  }
}

function runOfflineSyntheticFlow() {
  info('--- offline-synthetic-flow (sin red) ---');
  info(`module_file=${fileURLToPath(import.meta.url)}`);
  info(`module_dir=${__dirname}`);
  let failed = 0;

  const expectPass = (label, url) => {
    const r = withSyntheticUrl(url, () => evaluateIdentityFromEnv());
    if (!r.ok) {
      failed += 1;
      console.error(`[e2.1-it-preflight] FAIL ${label}: ${r.error}`);
      return;
    }
    info(`OK ${label}`);
  };
  const expectReject = (label, url) => {
    const r = withSyntheticUrl(url, () => evaluateIdentityFromEnv());
    if (r.ok) {
      failed += 1;
      console.error(`[e2.1-it-preflight] FAIL ${label}: debía rechazar`);
      return;
    }
    info(`OK ${label} (rechazado: ${r.error})`);
  };

  expectPass('synthetic IT aceptada', SYNTHETIC_IT_URL);
  expectReject('synthetic prod host drinkquest-db', SYNTHETIC_PROD_URL);
  expectReject('synthetic DB drinkquest en host IT', SYNTHETIC_PROD_DB_URL);
  expectReject('synthetic IT sin TLS', SYNTHETIC_NO_TLS_URL);

  // Resolución ESM: este archivo importa db-url-identity desde tools/, no desde %TEMP%.
  const identityMod = path.join(__dirname, 'db-url-identity.mjs');
  if (!fs.existsSync(identityMod)) {
    failed += 1;
    console.error(`[e2.1-it-preflight] FAIL missing ${identityMod}`);
  } else {
    info(`OK db-url-identity path exists beside preflight`);
  }

  if (failed > 0) fail(`offline-synthetic-flow falló (${failed})`);
  info('OFFLINE_SYNTHETIC_FLOW=PASS');
  process.exit(0);
}

function runSelfTest() {
  info('--- self-test (sin conexión) ---');
  let failed = 0;

  const expectOk = (label, fn) => {
    try {
      fn();
      info(`OK ${label}`);
    } catch (e) {
      failed += 1;
      console.error(`FAIL ${label}: ${e instanceof Error ? e.message : e}`);
    }
  };
  const expectFail = (label, fn) => {
    try {
      fn();
      failed += 1;
      console.error(`FAIL ${label}: debía rechazar`);
    } catch {
      info(`OK ${label}`);
    }
  };

  expectOk('TLS require', () => assertTls({ sslmode: 'require' }));
  expectFail('TLS disable', () => assertTls({ sslmode: 'disable' }));
  expectFail('TLS ausente', () => assertTls({ sslmode: '' }));

  expectFail('prod host drinkquest-db', () =>
    assertNotProduction({
      host: 'dpg-drinkquest-db-a.ohio-postgres.render.com',
      database: 'drinkquest',
    }),
  );
  expectFail('prod database name', () =>
    assertNotProduction({ host: 'example.com', database: 'drinkquest-db' }),
  );

  expectOk('pinned IT identity', () =>
    assertPinnedIt({
      ok: true,
      host: PINNED_IT_HOST,
      database: AUTHORIZED_IT_DATABASE,
      user: PINNED_IT_USER,
      port: '5432',
    }),
  );
  expectFail('wrong database', () =>
    assertPinnedIt({
      ok: true,
      host: PINNED_IT_HOST,
      database: 'drinkquest',
      user: PINNED_IT_USER,
      port: '5432',
    }),
  );
  expectFail('wrong user', () =>
    assertPinnedIt({
      ok: true,
      host: PINNED_IT_HOST,
      database: AUTHORIZED_IT_DATABASE,
      user: 'postgres',
      port: '5432',
    }),
  );

  const local = listLocalMigrations();
  expectOk(`local_migrations=${local.size} (>=60)`, () => {
    if (local.size < 60) throw new Error(`got ${local.size}`);
  });
  for (const name of EXPECTED_PENDING) {
    expectOk(`pending migration present locally: ${name}`, () => {
      if (!local.has(name)) throw new Error('missing');
    });
  }

  expectOk('isAuthorizedIntegrationTarget pin', () => {
    if (
      !isAuthorizedIntegrationTarget({
        ok: true,
        host: PINNED_IT_HOST,
        database: AUTHORIZED_IT_DATABASE,
      })
    ) {
      throw new Error('pin failed');
    }
  });

  if (failed > 0) fail(`self-test falló (${failed})`);
  info('SELF_TEST=PASS');
  process.exit(0);
}

async function main() {
  const args = new Set(process.argv.slice(2));
  if (args.has('--self-test')) {
    runSelfTest();
    return;
  }
  if (args.has('--identity-preview')) {
    runIdentityPreview();
    return;
  }
  if (args.has('--offline-synthetic-flow')) {
    runOfflineSyntheticFlow();
    return;
  }
  if (args.has('--checksum-offline-fixtures')) {
    runChecksumOfflineFixtures();
    await runDotenvIsolationOffline();
    process.exit(0);
    return;
  }
  if (args.has('--baseline-diff-offline')) {
    compareBaselineOffline();
    process.exit(0);
    return;
  }

  info('fase=6.3.7E.2.1 mode=READ_ONLY');
  info(`expected_host=${PINNED_IT_HOST}`);
  info(`expected_database=${AUTHORIZED_IT_DATABASE}`);
  info(`expected_user=${PINNED_IT_USER}`);
  info(`expected_applied_baseline=${EXPECTED_APPLIED_BASELINE}`);
  info(`expected_pending=${EXPECTED_PENDING.join(',')}`);

  const rawUrl = readExplicitEnv(URL_ENV);
  if (!rawUrl) {
    fail(
      `Falta ${URL_ENV}. Cárguela vía portapapeles (ver docs/FASE6_3_7E2_1_POSTGRESQL_IT_PREFLIGHT.md). No se lee .env ni DATABASE_URL.`,
    );
  }
  // Antes de cualquier import de Prisma: no debe usarse DATABASE_URL.
  if (readExplicitEnv('DATABASE_URL')) {
    info(
      'AVISO: DATABASE_URL ya estaba en el proceso (no se imprime) — se elimina antes de cargar Prisma. Conexión solo DRINKQUEST_TEST_DATABASE_URL.',
    );
    delete process.env.DATABASE_URL;
  }

  const preview = evaluateIdentityFromEnv();
  if (!preview.ok) {
    if (preview.identity) printIdentityPreview(preview.identity);
    fail(preview.error || 'identity failed');
  }
  const identity = preview.identity;
  info(`url_host=${identity.host}`);
  info(`url_port=${identity.port}`);
  info(`url_database=${identity.database}`);
  info(`url_user=${identity.user}`);
  info(`url_sslmode=${identity.sslmode || 'ausente'}`);

  const localMap = listLocalMigrations();
  info(`local_migrations=${localMap.size}`);
  info(`working_tree_crlf_files=${localMap._meta?.crlfWorkingTree ?? 0}`);
  info(`working_tree_bom_files=${localMap._meta?.bomWorkingTree ?? 0}`);
  info(
    'checksum_policy=multi_variant (git|trailingCrlf|crlfFromGit|wt≡git|bom); full-sha256; unexplained→NO_GO',
  );

  const PrismaClient = await loadPrismaClientIsolated();
  if (readExplicitEnv('DATABASE_URL')) {
    delete process.env.DATABASE_URL;
  }
  const prisma = new PrismaClient({
    datasources: { db: { url: rawUrl } },
    log: ['error'],
  });

  let exitCode = 0;
  try {
    await prisma.$connect();

    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
        await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = ${STATEMENT_TIMEOUT_MS}`);

        const roRows = await tx.$queryRaw`
          SELECT current_setting('transaction_read_only') AS transaction_read_only
        `;
        const ro = String((roRows[0] && roRows[0].transaction_read_only) || '');
        info(`transaction_read_only=${ro}`);
        if (ro !== 'on') {
          throw new Error('transaction_read_only no es on — abortando');
        }

        const idRows = await tx.$queryRaw`
          SELECT
            current_database() AS db,
            current_user AS usr,
            session_user AS session_usr,
            current_setting('server_version') AS server_version,
            (
              SELECT count(*)::int
              FROM information_schema.tables
              WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
            ) AS public_table_count
        `;
        const id = idRows[0];
        info(`current_database=${id.db}`);
        info(`current_user=${id.usr}`);
        info(`session_user=${id.session_usr}`);
        info(`server_version=${id.server_version}`);
        info(`public_table_count=${id.public_table_count}`);

        if (String(id.db) !== AUTHORIZED_IT_DATABASE) {
          throw new Error(`current_database()=${id.db} ≠ ${AUTHORIZED_IT_DATABASE}`);
        }
        if (String(id.usr) !== PINNED_IT_USER) {
          throw new Error(`current_user=${id.usr} ≠ ${PINNED_IT_USER}`);
        }

        const migs = await tx.$queryRaw`
          SELECT
            migration_name,
            checksum,
            finished_at,
            rolled_back_at,
            started_at,
            applied_steps_count
          FROM "_prisma_migrations"
          ORDER BY started_at ASC NULLS LAST, migration_name ASC
        `;

        const byName = groupMigrationRows(migs);
        const appliedNames = [];
        const failedUnresolved = [];
        const rolledBackNames = [];

        for (const [name, rows] of byName) {
          const hasFailed = rows.some((r) => r.finished_at == null && r.rolled_back_at == null);
          const hasApplied = rows.some((r) => r.finished_at != null && r.rolled_back_at == null);
          const hasRolled = rows.some((r) => r.rolled_back_at != null);
          if (hasFailed) failedUnresolved.push(name);
          if (hasApplied) appliedNames.push(name);
          if (hasRolled && !hasApplied) rolledBackNames.push(name);
        }

        info(`prisma_migrations_rows=${migs.length}`);
        info(`applied_ok_unique=${appliedNames.length}`);
        info(`failed_unresolved=${failedUnresolved.length}`);
        info(`rolled_back_only=${rolledBackNames.length}`);
        if (failedUnresolved.length) {
          for (const n of failedUnresolved) info(`  failed=${n}`);
        }

        let checksumChecked = 0;
        let checksumGitOnlyMismatches = 0;
        let checksumExplainedEol = 0;
        let checksumUnexplained = 0;
        const kindCounts = new Map();

        info('checksum_diagnostic_header=name|kind|pg|git|trailing|wt|wtEqGit');
        for (const name of appliedNames) {
          const local = localMap.get(name);
          if (!local) {
            info(`  checksum_skip=missing_local name=${name}`);
            continue;
          }
          const rows = byName.get(name) || [];
          const okRow = rows.find((r) => r.finished_at != null && r.rolled_back_at == null);
          if (!okRow?.checksum) continue;
          checksumChecked += 1;
          const remote = String(okRow.checksum).trim().toLowerCase();
          const classification = classifyRemoteChecksum(remote, local);
          kindCounts.set(
            classification.kind,
            (kindCounts.get(classification.kind) || 0) + 1,
          );

          if (local.variants.git && remote !== local.variants.git) {
            checksumGitOnlyMismatches += 1;
          }

          if (!classification.explained) {
            checksumUnexplained += 1;
            info(
              `  CHECKSUM_UNEXPLAINED ${name} kind=${classification.kind} pg=${shortHash(remote)} git=${shortHash(local.variants.git)} trailing=${shortHash(local.variants.trailingCrlfFromGit)} wt=${shortHash(local.variants.wt)} wtEqGit=${local.wtSqlEquivalentToGit}`,
            );
          } else if (classification.kind !== 'MATCH_GIT_BLOB') {
            checksumExplainedEol += 1;
            info(
              `  CHECKSUM_EXPLAINED ${name} kind=${classification.kind} pg=${shortHash(remote)} git=${shortHash(local.variants.git)} trailing=${shortHash(local.variants.trailingCrlfFromGit)}`,
            );
          }
        }

        info(`checksum_checked=${checksumChecked}`);
        info(
          `checksum_git_only_mismatches=${checksumGitOnlyMismatches} (métrica antigua E.2.1; puede ser EOL)`,
        );
        info(`checksum_explained_non_git=${checksumExplainedEol}`);
        info(`checksum_unexplained=${checksumUnexplained}`);
        // Compat con acta anterior: "mismatches" ahora = unexplained (bloqueantes).
        info(`checksum_mismatches=${checksumUnexplained}`);
        for (const [kind, n] of [...kindCounts.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
          info(`  checksum_kind_count ${kind}=${n}`);
        }

        const pendingExpected = [];
        const alreadyAppliedPending = [];
        for (const name of EXPECTED_PENDING) {
          if (appliedNames.includes(name)) alreadyAppliedPending.push(name);
          else pendingExpected.push(name);
        }
        info(`pending_expected_present=${pendingExpected.length}/${EXPECTED_PENDING.length}`);
        for (const n of pendingExpected) info(`  pending_ok=${n}`);
        for (const n of alreadyAppliedPending) info(`  already_applied=${n}`);

        const unexpectedLocalOnly = [...localMap.keys()].filter(
          (n) => !EXPECTED_PENDING.includes(n) && !appliedNames.includes(n),
        );
        info(`local_not_applied_other=${unexpectedLocalOnly.length}`);
        for (const n of unexpectedLocalOnly.slice(0, 20)) info(`  local_other=${n}`);

        // --- GO / NO-GO signals (solo lectura; no mutate) ---
        const signals = {
          identity_ok: true,
          tls_ok: true,
          read_only_ok: ro === 'on',
          applied_baseline_ok: appliedNames.length === EXPECTED_APPLIED_BASELINE,
          no_failed: failedUnresolved.length === 0,
          pending_two_ok:
            pendingExpected.length === EXPECTED_PENDING.length &&
            alreadyAppliedPending.length === 0,
          checksum_ok: checksumUnexplained === 0,
        };

        info(`signal_identity_ok=${signals.identity_ok}`);
        info(`signal_tls_ok=${signals.tls_ok}`);
        info(`signal_read_only_ok=${signals.read_only_ok}`);
        info(`signal_applied_baseline_ok=${signals.applied_baseline_ok} (got=${appliedNames.length})`);
        info(`signal_no_failed=${signals.no_failed}`);
        info(`signal_pending_two_ok=${signals.pending_two_ok}`);
        info(
          `signal_checksum_ok=${signals.checksum_ok} (unexplained=${checksumUnexplained}; git_only_mismatches=${checksumGitOnlyMismatches} informativo)`,
        );
        if (checksumGitOnlyMismatches > 0 && checksumUnexplained === 0) {
          info(
            'NOTE: diferencias vs git-blob explicadas por EOL/BOM (típico IT Windows Fase 6.2); no implica SQL distinto.',
          );
        }

        const goMigrateLater = Object.values(signals).every(Boolean);
        info(`VERDICT=${goMigrateLater ? 'GO_FOR_MIGRATE_PLANNING' : 'NO_GO'}`);
        if (!goMigrateLater) {
          exitCode = 2;
          info(
            'NO_GO: no autorizar migrate deploy hasta resolver señales en rojo (ver acta E.2.1).',
          );
        } else {
          info(
            'GO_FOR_MIGRATE_PLANNING: identidad/estado listos para una fase posterior de migrate (NO se ejecuta aquí).',
          );
        }
      },
      { maxWait: 10_000, timeout: 30_000 },
    );
  } catch (err) {
    fail(redactError(err));
  } finally {
    await prisma.$disconnect().catch(() => undefined);
  }

  process.exit(exitCode);
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main().catch((err) => {
    fail(redactError(err));
  });
}
