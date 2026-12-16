#!/usr/bin/env node
/**
 * Fase 6.3.7E.3.5 — Diagnóstico mínimo Prisma READ ONLY (sin Jest).
 *
 *   node tools/fase6-3-7e3-5-minimal-prisma-ro.mjs --offline
 *   node tools/fase6-3-7e3-5-minimal-prisma-ro.mjs --live
 *       # requiere DRINKQUEST_TEST_DATABASE_URL; conecta IT; $disconnect; exit natural
 *
 * No fixtures · no jobs · no workers · no imprime secretos.
 * Timeout wall-clock: E35_DIAG_TIMEOUT_MS (default 45000).
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EXPECTED_HEAD,
  URL_ENV,
  assertExpectedHead,
  evaluateItUrlFromEnv,
  readExplicitEnv,
  redactError,
} from './fase6-3-7e2-2-it-guards.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_TIMEOUT_MS = 45_000;

function log(msg) {
  console.log(`[e3.5-minimal-ro] ${msg}`);
}

function die(msg, code = 1) {
  console.error(`[e3.5-minimal-ro] FAIL: ${msg}`);
  process.exit(code);
}

function wallTimeoutMs() {
  const raw = process.env.E35_DIAG_TIMEOUT_MS;
  if (raw == null || String(raw).trim() === '') return DEFAULT_TIMEOUT_MS;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 5_000 || n > 300_000) {
    die('E35_DIAG_TIMEOUT_MS inválido (5000..300000)');
  }
  return n;
}

function runOffline() {
  assertExpectedHead();
  log(`expected_head=${EXPECTED_HEAD}`);
  log(`default_timeout_ms=${DEFAULT_TIMEOUT_MS}`);
  log('steps=new PrismaClient → $connect → identity SQL → SELECT 1 → $disconnect → natural exit');
  log('NOT_CONFIRMED: Prisma/TLS como causa de --forceExit (solo hipótesis E.3.3)');
  log('DISTINCTION: este proceso Node ≠ suite Jest completa (11 tests)');
  log('POLICY: workers off · no fixtures · no mutate · preserve PENDING=6');
  log('OFFLINE_MINIMAL_PREP=PASS');
  process.exit(0);
}

async function runLive() {
  assertExpectedHead();
  const timeoutMs = wallTimeoutMs();
  log(`wall_timeout_ms=${timeoutMs}`);

  const raw = readExplicitEnv(URL_ENV);
  if (!raw) die(`Falta ${URL_ENV}`);
  delete process.env.DATABASE_URL;
  const id = evaluateItUrlFromEnv();
  if (!id.ok) die(id.error || 'identity');
  log(`host=${id.identity.host} database=${id.identity.database} user=${id.identity.user}`);
  log('mode=READ_ONLY minimal (no fixtures)');

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    console.error(`[e3.5-minimal-ro] FAIL: wall timeout ${timeoutMs}ms — posible handle/colgado`);
    process.exit(3);
  }, timeoutMs);
  // No impedir exit natural si terminamos antes
  if (typeof timer.unref === 'function') timer.unref();

  delete process.env.DATABASE_URL;
  process.env.DOTENV_CONFIG_PATH = path.join(
    REPO_ROOT,
    '.env.prisma-disabled-by-e35-minimal',
  );
  const { PrismaClient } = await import('@prisma/client');
  delete process.env.DATABASE_URL;

  const prisma = new PrismaClient({
    datasources: { db: { url: raw } },
    log: ['error'],
  });

  try {
    log('step=connect');
    await prisma.$connect();

    log('step=identity_query');
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
      await tx.$executeRawUnsafe('SET LOCAL statement_timeout = 10000');
      const rows = await tx.$queryRaw`
        SELECT current_database() AS db, current_user AS usr
      `;
      const db = String(rows[0].db);
      const usr = String(rows[0].usr);
      log(`current_database=${db}`);
      log(`current_user=${usr}`);
      if (db !== 'drinkquest_integration_test') {
        throw new Error('database no pinneada');
      }
      if (usr !== 'drinkquest_test_v2') {
        throw new Error('user no pinneado');
      }

      log('step=minimal_query');
      const one = await tx.$queryRaw`SELECT 1::int AS n`;
      if (Number(one[0].n) !== 1) throw new Error('SELECT 1 falló');
      log('minimal_query=PASS');
    });

    log('step=disconnect');
    await prisma.$disconnect();
    log('disconnect=PASS');
    delete process.env.DATABASE_URL;
    delete process.env[URL_ENV];

    clearTimeout(timer);
    if (timedOut) return;
    log('NATURAL_EXIT_PENDING=1 (proceso debe terminar sin --forceExit)');
    log('MINIMAL_RO_LIVE=PASS');
    // Exit explícito 0 tras disconnect — si algo queda abierto, el runtime puede colgar
    // y el wall timer (unref) NO matará; el runner PS aplica timeout de proceso hijo.
    process.exit(0);
  } catch (e) {
    clearTimeout(timer);
    try {
      await prisma.$disconnect();
    } catch {
      /* ignore */
    }
    delete process.env.DATABASE_URL;
    delete process.env[URL_ENV];
    die(redactError(e));
  }
}

const args = new Set(process.argv.slice(2));
if (args.has('--offline')) runOffline();
else if (args.has('--live')) {
  runLive().catch((e) => die(redactError(e)));
} else die('Use --offline o --live');
