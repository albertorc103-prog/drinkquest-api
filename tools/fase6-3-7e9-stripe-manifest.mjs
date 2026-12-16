/**
 * Manifiesto de recursos Stripe/IT creados en una corrida E.9.
 * Cleanup solo con entrada de manifiesto + runId + dq_e9_fixture (no solo metadata mutable).
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  FIXTURE_METADATA_RUN_KEY,
  FIXTURE_METADATA_SLOT_KEY,
  assertHistoricalResourceProtected,
} from './fase6-3-7e9-stripe-prep.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_RUNS_ROOT = path.resolve(__dirname, '..', '..', 'backups', 'fase6-3-7e9-runs');

export function newRunId() {
  return randomBytes(4).toString('hex');
}

export function createEmptyManifest(runId, meta = {}) {
  const now = new Date().toISOString();
  return {
    version: 1,
    runId: String(runId),
    createdAt: now,
    updatedAt: now,
    status: 'open',
    meta: { ...meta },
    resources: [],
  };
}

export function fingerprintId(id) {
  return createHash('sha256').update(String(id)).digest('hex').slice(0, 12);
}

/**
 * @param {object} manifest
 * @param {{ type: string, id: string, slot?: string, immutableToken?: string, extra?: object }} entry
 */
export function recordResource(manifest, entry) {
  if (!manifest || !Array.isArray(manifest.resources)) throw new Error('manifest_invalid');
  const type = String(entry.type || '').trim();
  const id = String(entry.id || '').trim();
  if (!type || !id) throw new Error('manifest_entry_incomplete');
  const token =
    entry.immutableToken ||
    createHash('sha256')
      .update(`${manifest.runId}|${type}|${id}|${entry.slot || ''}`)
      .digest('hex')
      .slice(0, 24);
  const row = {
    type,
    id,
    idFp: fingerprintId(id),
    slot: entry.slot || null,
    immutableToken: token,
    createdAt: new Date().toISOString(),
    deletedAt: null,
    extra: entry.extra || {},
  };
  const dup = manifest.resources.find((r) => r.type === type && r.id === id && !r.deletedAt);
  if (dup) return dup;
  manifest.resources.push(row);
  manifest.updatedAt = row.createdAt;
  return row;
}

export function markDeleted(manifest, type, id) {
  const row = manifest.resources.find((r) => r.type === type && r.id === id && !r.deletedAt);
  if (!row) return false;
  row.deletedAt = new Date().toISOString();
  manifest.updatedAt = row.deletedAt;
  return true;
}

export function activeResources(manifest, type) {
  return (manifest.resources || []).filter((r) => !r.deletedAt && (!type || r.type === type));
}

export function assertManifestOwns(manifest, resource, type) {
  const id = String(resource?.id || '').trim();
  const owned = activeResources(manifest, type).some((r) => r.id === id);
  if (!owned) throw new Error(`manifest_does_not_own type=${type} id_fp=${fingerprintId(id)}`);
  assertHistoricalResourceProtected(
    {
      metadata: {
        ...(resource?.metadata || {}),
        [FIXTURE_METADATA_RUN_KEY]: manifest.runId,
        [FIXTURE_METADATA_SLOT_KEY]: resource?.metadata?.[FIXTURE_METADATA_SLOT_KEY] || 'slot',
        dq_e9_fixture: '1',
      },
    },
    manifest.runId,
  );
  return true;
}

export function resolveManifestPath(runId, runsRoot = DEFAULT_RUNS_ROOT) {
  return path.join(runsRoot, String(runId), 'manifest.json');
}

export function saveManifest(manifest, runsRoot = DEFAULT_RUNS_ROOT) {
  const dir = path.join(runsRoot, manifest.runId);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'manifest.json');
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
  return file;
}

export function loadManifest(runId, runsRoot = DEFAULT_RUNS_ROOT) {
  const file = resolveManifestPath(runId, runsRoot);
  if (!fs.existsSync(file)) throw new Error(`manifest_missing runId=${runId}`);
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (String(raw.runId) !== String(runId)) throw new Error('manifest_run_id_mismatch');
  return raw;
}

export function tryLoadManifest(runId, runsRoot = DEFAULT_RUNS_ROOT) {
  try {
    return loadManifest(runId, runsRoot);
  } catch {
    return null;
  }
}

export function runOfflineManifestGuards() {
  const runId = 'abcd1234';
  const m = createEmptyManifest(runId, { phase: 'e9.6-offline' });
  const clock = recordResource(m, { type: 'test_clock', id: 'clock_test_1', slot: 'bara' });
  const cust = recordResource(m, {
    type: 'customer',
    id: 'cus_test_1',
    slot: 'bara',
    extra: { testClockId: clock.id },
  });
  if (activeResources(m, 'customer').length !== 1) throw new Error('manifest_active_count');
  assertManifestOwns(m, { id: cust.id, metadata: { [FIXTURE_METADATA_RUN_KEY]: runId } }, 'customer');
  let foreignBlocked = false;
  try {
    assertManifestOwns(m, { id: 'cus_foreign', metadata: {} }, 'customer');
  } catch {
    foreignBlocked = true;
  }
  if (!foreignBlocked) throw new Error('manifest_must_block_foreign');
  markDeleted(m, 'customer', cust.id);
  if (activeResources(m, 'customer').length !== 0) throw new Error('manifest_mark_deleted');
  console.log('[e9-manifest] OFFLINE_E9_MANIFEST=PASS');
  return true;
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  try {
    runOfflineManifestGuards();
  } catch (err) {
    console.error(`[e9-manifest] FAIL: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
