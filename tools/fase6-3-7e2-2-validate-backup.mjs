#!/usr/bin/env node
/**
 * Valida un pg_dump custom (-Fc): tamaño, SHA-256, pg_restore --list, errores básicos.
 * No imprime secretos. No conecta a PostgreSQL.
 *
 *   node tools/fase6-3-7e2-2-validate-backup.mjs --dump <file> [--out-dir <dir>]
 *   node tools/fase6-3-7e2-2-validate-backup.mjs --offline-fixture
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, fail, info, sha256File } from './fase6-3-7e2-2-it-guards.mjs';

function findPgRestore() {
  const fromPath = spawnSync('where.exe', ['pg_restore'], { encoding: 'utf8' });
  if (fromPath.status === 0) {
    const line = String(fromPath.stdout || '')
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find(Boolean);
    if (line) return line;
  }
  for (const ver of ['18', '17', '16']) {
    const p = `C:\\Program Files\\PostgreSQL\\${ver}\\bin\\pg_restore.exe`;
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function parseArgs(argv) {
  const out = { dump: null, outDir: null, offlineFixture: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--dump') out.dump = argv[++i];
    else if (argv[i] === '--out-dir') out.outDir = argv[++i];
    else if (argv[i] === '--offline-fixture') out.offlineFixture = true;
  }
  return out;
}

function validateDumpFile(dumpPath, outDir) {
  if (!fs.existsSync(dumpPath)) fail(`dump ausente: ${dumpPath}`);
  const st = fs.statSync(dumpPath);
  if (st.size < 64) fail(`dump demasiado pequeño (${st.size} bytes)`);
  const sha = sha256File(dumpPath);
  info(`dump_path=${dumpPath}`);
  info(`dump_bytes=${st.size}`);
  info(`dump_sha256=${sha}`);

  const pgRestore = findPgRestore();
  if (!pgRestore) {
    fail('pg_restore no disponible — no se puede inventariar el dump');
  }
  info(`pg_restore=${pgRestore}`);

  const list = spawnSync(pgRestore, ['--list', dumpPath], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  if (list.status !== 0) {
    fail(`pg_restore --list falló exit=${list.status}: ${(list.stderr || '').slice(0, 200)}`);
  }
  const listText = String(list.stdout || '');
  const lines = listText.split(/\r?\n/).filter((l) => l.trim());
  info(`pg_restore_list_lines=${lines.length}`);
  if (lines.length < 5) fail('inventario pg_restore sospechosamente corto');

  // Señales de error típicas en listado
  if (/error:/i.test(listText) && !/ARCHIVING/i.test(listText)) {
    fail('pg_restore --list contiene error:');
  }

  const manifest = {
    validatedAt: new Date().toISOString(),
    dumpFile: path.basename(dumpPath),
    bytes: st.size,
    sha256: sha,
    pgRestoreListLines: lines.length,
    format: 'custom',
    ok: true,
  };
  const destDir = outDir || path.dirname(dumpPath);
  fs.mkdirSync(destDir, { recursive: true });
  const manifestPath = path.join(destDir, 'MANIFEST.json');
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  const listPath = path.join(destDir, 'pg_restore_list.txt');
  fs.writeFileSync(listPath, listText, 'utf8');
  info(`manifest=${manifestPath}`);
  info('VALIDATE_BACKUP=PASS');
  return manifest;
}

function runOfflineFixture() {
  info('--- validate-backup offline fixture ---');
  const dir = path.join(REPO_ROOT, 'backups', '_e22-validate-offline');
  fs.mkdirSync(dir, { recursive: true });
  const dump = path.join(dir, 'fake.pgdump');
  fs.writeFileSync(dump, 'NOT_A_REAL_DUMP');
  const sz = fs.statSync(dump).size;
  const sha = sha256File(dump);
  if (sz >= 64) fail('fixture size check unexpected');
  info(`OK dump falso rechazable por tamaño bytes=${sz} sha=${sha.slice(0, 12)}`);
  if (!findPgRestore()) {
    info('NOTE pg_restore=MISSING (prepare documentará GO_CLIENT=NO hasta instalar cliente)');
  }
  info('VALIDATE_BACKUP_OFFLINE_FIXTURE=PASS');
  process.exit(0);
}

const args = parseArgs(process.argv.slice(2));
if (args.offlineFixture) {
  runOfflineFixture();
} else if (!args.dump) {
  fail('Uso: --dump <file> [--out-dir <dir>] | --offline-fixture');
} else {
  validateDumpFile(path.resolve(args.dump), args.outDir ? path.resolve(args.outDir) : null);
}
