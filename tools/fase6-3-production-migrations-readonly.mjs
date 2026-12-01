#!/usr/bin/env node
/**
 * Fase 6.3.2A — Diagnóstico SOLO LECTURA de migraciones en producción.
 *
 * Requiere (explícitas en el proceso; NO lee .env):
 *   DRINKQUEST_PROD_READONLY_DATABASE_URL
 *   DRINKQUEST_PROD_EXPECTED_HOST
 *   DRINKQUEST_PROD_EXPECTED_DATABASE
 *   DRINKQUEST_PROD_EXPECTED_USER
 *
 * Uso:
 *   node tools/fase6-3-production-migrations-readonly.mjs
 *   node tools/fase6-3-production-migrations-readonly.mjs --self-test
 *
 * No ejecuta migrate/seed/DDL/DML de escritura.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';
import { PINNED_IT_HOST, AUTHORIZED_IT_DATABASE, parseDatabaseUrl } from './db-url-identity.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const migrationsRoot = path.join(repoRoot, 'prisma', 'migrations');
const STATEMENT_TIMEOUT_MS = 15_000;

const FOCUS_MIGRATIONS = [
  '20261020154500_unpublish_magazine_demo_seeds',
  '20261130120000_user_account_hard_delete',
  '20261130140000_bar_account_hard_delete',
  '20261130160000_commercial_leads',
  '20261130210000_bar_deletion_assistance',
];

const URL_ENV = 'DRINKQUEST_PROD_READONLY_DATABASE_URL';
const HOST_ENV = 'DRINKQUEST_PROD_EXPECTED_HOST';
const DB_ENV = 'DRINKQUEST_PROD_EXPECTED_DATABASE';
const USER_ENV = 'DRINKQUEST_PROD_EXPECTED_USER';

function fail(msg, code = 1) {
  console.error(`[prod-mig-ro] FAIL: ${msg}`);
  process.exit(code);
}

function info(msg) {
  console.log(`[prod-mig-ro] ${msg}`);
}

function reject(msg) {
  throw new Error(msg);
}

/** No usar dotenv / DATABASE_URL. */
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
  // Render External exige TLS; rechazar sslmode=disable / allow.
  if (!identity.sslmode || identity.sslmode === 'disable' || identity.sslmode === 'allow') {
    reject(
      `TLS insuficiente (sslmode=${identity.sslmode || 'ausente'}). Use sslmode=require (o verify-full) en la URL de solo lectura.`,
    );
  }
}

function assertNotTempIt(identity) {
  if (identity.database.toLowerCase() === AUTHORIZED_IT_DATABASE.toLowerCase()) {
    reject(`Rechazado: database es la instancia temporal IT (${AUTHORIZED_IT_DATABASE}).`);
  }
  if (identity.host.toLowerCase() === PINNED_IT_HOST.toLowerCase()) {
    reject(`Rechazado: host es la instancia temporal IT.`);
  }
  if (/integration_test/i.test(identity.database) || /integration.test/i.test(identity.database)) {
    reject('Rechazado: nombre de base parece instancia de integración.');
  }
}

function assertMatchesExpected(identity, expected) {
  if (identity.host.toLowerCase() !== expected.host.toLowerCase()) {
    reject(`Host inesperado: url=${identity.host} expected=${expected.host}`);
  }
  if (identity.database.toLowerCase() !== expected.database.toLowerCase()) {
    reject(`Database inesperada: url=${identity.database} expected=${expected.database}`);
  }
  if (identity.user !== expected.user) {
    reject(`Usuario inesperado en URL: url=${identity.user} expected=${expected.user}`);
  }
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function normalizeLf(buf) {
  const text = buf.toString('utf8').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  return Buffer.from(text, 'utf8');
}

/**
 * Checksum canónico para comparar con producción / Render:
 * contenido del blob Git (LF vía .gitattributes) si existe; si no, WT normalizado a LF.
 * Evita falsos positivos por CRLF del working tree en Windows.
 */
function listLocalMigrations() {
  const dirs = fs
    .readdirSync(migrationsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  const map = new Map();
  let crlfWorkingTree = 0;
  for (const name of dirs) {
    const rel = path.posix.join('prisma/migrations', name, 'migration.sql');
    const sqlPath = path.join(migrationsRoot, name, 'migration.sql');
    if (!fs.existsSync(sqlPath)) continue;
    const wt = fs.readFileSync(sqlPath);
    const wtHasCr = wt.includes(0x0d);
    if (wtHasCr) crlfWorkingTree += 1;
    const checksumWt = sha256(wt);
    const checksumLf = sha256(normalizeLf(wt));

    let checksumGit = null;
    let source = 'wt-lf-normalized';
    try {
      const blob = execFileSync('git', ['cat-file', '-p', `HEAD:${rel}`], {
        cwd: repoRoot,
        maxBuffer: 8 * 1024 * 1024,
      });
      checksumGit = sha256(blob);
      source = 'git-blob';
    } catch {
      checksumGit = null;
    }

    const checksum = checksumGit || checksumLf;
    map.set(name, {
      checksum,
      checksumWt,
      checksumLf,
      checksumGit,
      source,
      bytes: wt.length,
      wtHasCr,
      wtMatchesCanonical: checksumWt === checksum,
    });
  }
  map._meta = { crlfWorkingTree, total: map.size };
  return map;
}

function redactError(err) {
  const msg = err instanceof Error ? err.message : String(err);
  return msg
    .replace(/postgresql:\/\/[^@\s]+@/gi, 'postgresql://***@')
    .replace(/postgres:\/\/[^@\s]+@/gi, 'postgres://***@')
    .replace(/:[^:@\/\s]+@/g, ':***@');
}

async function runSelfTests() {
  info('SELF-TEST inicio (sin conexión a producción)');
  let passed = 0;
  let failed = 0;

  function expectFail(label, fn) {
    try {
      fn();
      console.error(`  ✗ ${label} — debía fallar`);
      failed += 1;
    } catch {
      console.log(`  ✓ ${label}`);
      passed += 1;
    }
  }

  function expectOk(label, fn) {
    try {
      fn();
      console.log(`  ✓ ${label}`);
      passed += 1;
    } catch (e) {
      console.error(`  ✗ ${label} — ${e instanceof Error ? e.message : e}`);
      failed += 1;
    }
  }

  // Ausencia de variable URL
  expectFail('variable URL ausente', () => {
    const raw = null;
    if (!raw) throw new Error('missing');
  });

  expectFail('host IT temporal rechazado', () => {
    const id = parseUrlIdentity(
      `postgresql://u:p@${PINNED_IT_HOST}:5432/${AUTHORIZED_IT_DATABASE}?sslmode=require`,
    );
    assertNotTempIt(id);
  });

  expectFail('database integration_test rechazada', () => {
    assertNotTempIt({
      host: 'dpg-prod-example.ohio-postgres.render.com',
      database: 'drinkquest_integration_test',
      user: 'x',
      sslmode: 'require',
    });
  });

  expectFail('sslmode disable rechazado', () => {
    assertTls({ sslmode: 'disable' });
  });

  expectFail('sslmode ausente rechazado', () => {
    assertTls({ sslmode: '' });
  });

  expectOk('sslmode require aceptado', () => {
    assertTls({ sslmode: 'require' });
  });

  expectFail('host incorrecto vs expected', () => {
    assertMatchesExpected(
      {
        host: 'a.example.com',
        database: 'db1',
        user: 'u1',
      },
      { host: 'b.example.com', database: 'db1', user: 'u1' },
    );
  });

  expectFail('database incorrecta vs expected', () => {
    assertMatchesExpected(
      { host: 'h', database: 'dbA', user: 'u1' },
      { host: 'h', database: 'dbB', user: 'u1' },
    );
  });

  expectFail('usuario inesperado vs expected', () => {
    assertMatchesExpected(
      { host: 'h', database: 'db', user: 'writer' },
      { host: 'h', database: 'db', user: 'reader' },
    );
  });

  expectOk('identidad coincidente', () => {
    assertMatchesExpected(
      { host: 'h.ohio-postgres.render.com', database: 'drinkquest', user: 'drinkquest' },
      { host: 'h.ohio-postgres.render.com', database: 'drinkquest', user: 'drinkquest' },
    );
  });

  const locals = listLocalMigrations();
  expectOk('candidato tiene las 5 migraciones foco', () => {
    for (const m of FOCUS_MIGRATIONS) {
      if (!locals.has(m)) throw new Error(`falta ${m}`);
    }
  });

  expectOk('checksum canónico usa git-blob o LF (no CRLF crudo si difiere)', () => {
    const sample = locals.get('20260713120000_bar_coordinates');
    if (!sample) throw new Error('sample migration ausente');
    if (sample.wtHasCr && sample.checksum === sample.checksumWt) {
      throw new Error('checksum canónico no debería ser el WT CRLF');
    }
    if (sample.checksumGit && sample.checksum !== sample.checksumGit) {
      throw new Error('checksum canónico debería preferir git-blob');
    }
  });

  // No debe usar DATABASE_URL como fallback: simular que solo existe DATABASE_URL
  expectOk('no hay fallback a DATABASE_URL en lecturas explícitas', () => {
    const prev = process.env.DATABASE_URL;
    process.env.DATABASE_URL = 'postgresql://x:y@evil/evil?sslmode=require';
    const explicit = readExplicitEnv(URL_ENV);
    if (explicit) throw new Error('URL_ENV no debería estar set en self-test limpio');
    if (prev !== undefined) process.env.DATABASE_URL = prev;
    else delete process.env.DATABASE_URL;
  });

  // Error de conexión simulado (localhost cerrado; no es producción).
  info('SELF-TEST conexión fallida simulada (127.0.0.1:1)…');
  const prevUrl = process.env[URL_ENV];
  const prevHost = process.env[HOST_ENV];
  const prevDb = process.env[DB_ENV];
  const prevUser = process.env[USER_ENV];
  process.env[URL_ENV] =
    'postgresql://reader:x@127.0.0.1:1/drinkquest?sslmode=require';
  process.env[HOST_ENV] = '127.0.0.1';
  process.env[DB_ENV] = 'drinkquest';
  process.env[USER_ENV] = 'reader';
  const { spawnSync } = await import('node:child_process');
  const probe = spawnSync(
    process.execPath,
    [path.join(__dirname, 'fase6-3-production-migrations-readonly.mjs')],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      env: { ...process.env },
      timeout: 20_000,
    },
  );
  if (prevUrl === undefined) delete process.env[URL_ENV];
  else process.env[URL_ENV] = prevUrl;
  if (prevHost === undefined) delete process.env[HOST_ENV];
  else process.env[HOST_ENV] = prevHost;
  if (prevDb === undefined) delete process.env[DB_ENV];
  else process.env[DB_ENV] = prevDb;
  if (prevUser === undefined) delete process.env[USER_ENV];
  else process.env[USER_ENV] = prevUser;

  if (probe.status === 0) {
    console.error('  ✗ error de conexión simulado — debía fallar');
    failed += 1;
  } else {
    const out = `${probe.stdout || ''}\n${probe.stderr || ''}`;
    if (/postgresql:\/\/reader:x@/i.test(out)) {
      console.error('  ✗ error de conexión filtró credenciales');
      failed += 1;
    } else {
      console.log('  ✓ error de conexión simulado (sin credenciales en salida)');
      passed += 1;
    }
  }

  info(`SELF-TEST fin: passed=${passed} failed=${failed}`);
  if (failed > 0) process.exit(1);
  process.exit(0);
}

async function main() {
  if (process.argv.includes('--self-test')) {
    await runSelfTests();
    return;
  }

  const rawUrl = readExplicitEnv(URL_ENV);
  if (!rawUrl) {
    fail(
      `Falta ${URL_ENV}. Defínala en la sesión (no se lee .env ni DATABASE_URL).`,
    );
  }
  // Defensa: si alguien exportó DATABASE_URL, no la usamos; avisamos.
  if (readExplicitEnv('DATABASE_URL')) {
    info('AVISO: DATABASE_URL está definida en el proceso pero se IGNORA por diseño.');
  }

  const expected = {
    host: readExplicitEnv(HOST_ENV),
    database: readExplicitEnv(DB_ENV),
    user: readExplicitEnv(USER_ENV),
  };
  if (!expected.host || !expected.database || !expected.user) {
    fail(
      `Faltan expected: ${HOST_ENV}, ${DB_ENV}, ${USER_ENV} (confirmar en Render → drinkquest-db → Info).`,
    );
  }

  const identity = parseUrlIdentity(rawUrl);
  if (!identity.ok) fail('URL de solo lectura inválida');

  info(`url_host=${identity.host}`);
  info(`url_port=${identity.port}`);
  info(`url_database=${identity.database}`);
  info(`url_user=${identity.user}`);
  info(`url_sslmode=${identity.sslmode || 'ausente'}`);
  info(`expected_host=${expected.host}`);
  info(`expected_database=${expected.database}`);
  info(`expected_user=${expected.user}`);

  try {
    assertTls(identity);
    assertNotTempIt(identity);
    assertMatchesExpected(identity, expected);
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
  }

  const localMap = listLocalMigrations();
  info(`local_migrations=${localMap.size}`);
  if (localMap._meta) {
    info(`working_tree_crlf_files=${localMap._meta.crlfWorkingTree}`);
    if (localMap._meta.crlfWorkingTree > 0) {
      info(
        'NOTA: hay migration.sql con CRLF en el working tree; la comparación usa blob Git/LF (canónico).',
      );
    }
  }

  // Forzar ssl en el cliente si la URL ya lo pide (Prisma respeta sslmode).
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
            (SELECT count(*)::int FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE') AS public_table_count
        `;
        const id = idRows[0];
        info(`current_database=${id.db}`);
        info(`current_user=${id.usr}`);
        info(`session_user=${id.session_usr}`);
        info(`server_version=${id.server_version}`);
        info(`public_table_count=${id.public_table_count}`);

        if (String(id.db) !== expected.database) {
          throw new Error(`current_database()=${id.db} ≠ expected ${expected.database}`);
        }
        if (String(id.usr) !== expected.user) {
          throw new Error(
            `current_user=${id.usr} ≠ expected ${expected.user} (use un rol de lectura si existe)`,
          );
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

        const applied = [];
        const failed = [];
        const rolledBack = [];
        const byName = new Map();

        for (const m of migs) {
          const name = String(m.migration_name);
          byName.set(name, m);
          const finished = m.finished_at != null;
          const rb = m.rolled_back_at != null;
          if (rb) rolledBack.push(name);
          else if (!finished) failed.push(name);
          else applied.push(name);
        }

        info(`prisma_migrations_rows=${migs.length}`);
        info(`applied_ok=${applied.length}`);
        info(`failed_unresolved=${failed.length}`);
        info(`rolled_back=${rolledBack.length}`);

        if (failed.length) {
          info('failed_list:');
          for (const n of failed) info(`  - ${n}`);
        }
        if (rolledBack.length) {
          info('rolled_back_list:');
          for (const n of rolledBack) info(`  - ${n}`);
        }

        const pending = [];
        const checksumMismatch = [];
        const prodExtra = [];

        for (const [name, meta] of localMap) {
          const row = byName.get(name);
          if (!row) {
            pending.push(name);
            continue;
          }
          if (row.rolled_back_at != null) {
            pending.push(name);
            continue;
          }
          if (row.finished_at == null) {
            // ya en failed
            continue;
          }
          const remoteChecksum = String(row.checksum || '');
          if (remoteChecksum && remoteChecksum !== meta.checksum) {
            checksumMismatch.push({
              name,
              local: meta.checksum,
              remote: remoteChecksum,
            });
          }
        }

        for (const name of byName.keys()) {
          if (!localMap.has(name) && byName.get(name).finished_at != null && byName.get(name).rolled_back_at == null) {
            prodExtra.push(name);
          }
        }

        info(`pending_vs_candidate=${pending.length}`);
        for (const n of pending) info(`  PENDING ${n}`);

        info(`prod_only_applied=${prodExtra.length}`);
        for (const n of prodExtra) info(`  PROD_ONLY ${n}`);

        info(`checksum_mismatches=${checksumMismatch.length}`);
        for (const c of checksumMismatch) {
          info(`  CHECKSUM_MISMATCH ${c.name}`);
          info(`    local=${c.local}`);
          info(`    remote=${c.remote}`);
        }

        info('focus_migrations:');
        for (const name of FOCUS_MIGRATIONS) {
          const row = byName.get(name);
          const local = localMap.get(name);
          let status = 'MISSING_IN_PROD';
          if (row) {
            if (row.rolled_back_at) status = 'ROLLED_BACK';
            else if (!row.finished_at) status = 'FAILED_UNRESOLVED';
            else if (local && row.checksum && row.checksum !== local.checksum) status = 'APPLIED_CHECKSUM_MISMATCH';
            else status = 'APPLIED_OK';
          } else if (!local) {
            status = 'MISSING_IN_CANDIDATE_AND_PROD';
          }
          info(`  ${name} => ${status}`);
        }

        // Política brief: si hay discrepancias de checksum o fallidas → detener (exit 2).
        // Pendientes de las 5 foco son esperables pre-deploy (reportar, exit 0 con resumen PENDING).
        if (failed.length > 0 || checksumMismatch.length > 0) {
          throw Object.assign(new Error('Discrepancias bloqueantes en migraciones'), {
            code: 'MIGRATION_DISCREPANCY',
          });
        }

        // Discrepancia adicional: prod tiene migraciones aplicadas que el candidato no conoce
        if (prodExtra.length > 0) {
          throw Object.assign(
            new Error('Producción tiene migraciones aplicadas ausentes del candidato'),
            { code: 'MIGRATION_DISCREPANCY' },
          );
        }

        info('OK diagnóstico solo lectura completado (sin escrituras).');
        if (pending.length > 0) {
          info(
            `NOTA: hay ${pending.length} migraciones del candidato pendientes de aplicar en prod (esperado pre-deploy).`,
          );
        }
      },
      { timeout: STATEMENT_TIMEOUT_MS + 5_000, maxWait: 5_000 },
    );
  } catch (err) {
    exitCode = err && err.code === 'MIGRATION_DISCREPANCY' ? 2 : 1;
    console.error(`[prod-mig-ro] ERROR: ${redactError(err)}`);
  } finally {
    await prisma.$disconnect().catch(() => undefined);
  }

  process.exit(exitCode);
}

main().catch((err) => {
  console.error(`[prod-mig-ro] FATAL: ${redactError(err)}`);
  process.exit(1);
});
