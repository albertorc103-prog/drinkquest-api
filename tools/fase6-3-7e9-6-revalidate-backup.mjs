#!/usr/bin/env node
/**
 * Revalida el respaldo E.9.6 existente (MANIFEST + SHA + bytes). No genera dump.
 */
import { pathToFileURL } from 'node:url';
import {
  CLOSED_BACKUP_E9,
  assertBackupManifestValid,
  info,
} from './fase6-3-7e2-2-it-guards.mjs';

function parseArgs(argv) {
  const out = {
    manifest: null,
    sha: CLOSED_BACKUP_E9.sha256,
    bytes: CLOSED_BACKUP_E9.bytes,
  };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--manifest') out.manifest = argv[++i];
    else if (argv[i] === '--sha256') out.sha = argv[++i];
    else if (argv[i] === '--bytes') out.bytes = Number(argv[++i]);
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const manifest =
    args.manifest ||
    `${CLOSED_BACKUP_E9.dir}\\MANIFEST.json`;
  info(`manifest=${manifest}`);
  info(`expected_sha256=${args.sha}`);
  info(`expected_bytes=${args.bytes}`);
  const r = assertBackupManifestValid(manifest, {
    expectedSha256: args.sha,
    expectedBytes: args.bytes,
  });
  info(`dump_path=${r.dumpPath}`);
  info(`live_sha256=${r.liveSha}`);
  info(`live_bytes=${r.liveBytes}`);
  info('REVALIDATE_BACKUP=PASS');
  info('NO_NEW_DUMP=1');
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  try {
    main();
  } catch (err) {
    console.error(
      `[e9.6-revalidate-backup] FAIL: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  }
}
