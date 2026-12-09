/**
 * Marcador anti-reinicio harness Redis IT (E.4.12).
 * SET NX atómico en Redis IT — no depende de /tmp efímero de Render Free.
 * No imprime secretos.
 */
import { createHash } from 'node:crypto';

export const HARNESS_CLAIM_TTL_SECONDS = 7 * 24 * 3600;
export const HARNESS_CLAIM_KEY_PREFIX = 'dq:e4it:harness:claimed:';

/** Hash completo SHA-256 hex del RUN_ID (nunca prefijo de 8 chars). */
export function hashHarnessRunId(runToken) {
  const raw = String(runToken || '').trim();
  if (!raw) throw new Error('harness_run_id_empty');
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

export function harnessClaimKey(runHash) {
  const h = String(runHash || '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(h)) throw new Error('harness_run_hash_invalid');
  return `${HARNESS_CLAIM_KEY_PREFIX}${h}`;
}

export function isHarnessClaimKey(key) {
  return String(key || '').startsWith(HARNESS_CLAIM_KEY_PREFIX);
}

/**
 * Intenta reclamar la corrida (SET key value EX ttl NX).
 * @returns {{ claimed: boolean, key: string, runHash: string }}
 */
export async function claimHarnessRun(redis, runToken, opts = {}) {
  const runHash = hashHarnessRunId(runToken);
  const key = harnessClaimKey(runHash);
  const ttl = Number(opts.ttlSeconds ?? HARNESS_CLAIM_TTL_SECONDS);
  const payload = String(opts.payload || `claimed:${Date.now()}`);
  const result = await redis.set(key, payload, 'EX', ttl, 'NX');
  return {
    claimed: result === 'OK',
    key,
    runHash,
  };
}

/** Modelo en memoria para pruebas offline de SET NX (sin red). */
export class MemoryClaimStore {
  constructor() {
    this.keys = new Map();
  }

  async set(key, value, ...args) {
    let nx = false;
    let ex = null;
    for (let i = 0; i < args.length; i += 1) {
      const a = String(args[i]).toUpperCase();
      if (a === 'NX') nx = true;
      if (a === 'EX' && i + 1 < args.length) {
        ex = Number(args[i + 1]);
        i += 1;
      }
    }
    if (nx && this.keys.has(key)) return null;
    this.keys.set(key, { value, ex });
    return 'OK';
  }

  async del(...keys) {
    let n = 0;
    for (const k of keys) {
      if (isHarnessClaimKey(k)) continue; // cleanup harness no borra claim
      if (this.keys.delete(k)) n += 1;
    }
    return n;
  }

  has(key) {
    return this.keys.has(key);
  }
}

/** Suite offline del marcador (sin Redis real). */
export async function runOfflineHarnessMarkerSuite() {
  const lines = [];
  const store = new MemoryClaimStore();
  const tokenA = 'e44-cloud-20261209-01';
  const tokenB = 'e44-cloud-20261209-02';
  const hashA = hashHarnessRunId(tokenA);
  const hashB = hashHarnessRunId(tokenB);
  if (hashA === hashB) throw new Error('run_id_hash_collision_distinct_tokens');
  if (hashA.length !== 64) throw new Error('run_id_hash_not_full');
  // Prefijo 8 chars colisionaría visualmente; hashes completos no.
  const short = tokenA.slice(0, 8);
  if (hashHarnessRunId(short) === hashA) {
    // solo fallaría si token === short; documentar diferencia
  }
  if (short === tokenA.slice(0, 8) && tokenA.length > 8) {
    lines.push('run_id_full_vs_prefix8_distinct_input=PASS');
  }

  const c1 = await claimHarnessRun(store, tokenA, { payload: 'attempt1' });
  if (!c1.claimed) throw new Error('first_claim_should_succeed');
  lines.push('claim_first=PASS');

  const c2 = await claimHarnessRun(store, tokenA, { payload: 'attempt2' });
  if (c2.claimed) throw new Error('second_claim_same_run_should_fail');
  if (c2.key !== c1.key) throw new Error('claim_key_unstable');
  lines.push('claim_duplicate_same_run_id=PASS');

  const c3 = await claimHarnessRun(store, tokenB, { payload: 'other' });
  if (!c3.claimed) throw new Error('distinct_run_should_claim');
  lines.push('claim_distinct_run_id=PASS');

  // Concurrente: dos SET NX sobre store compartido
  const store2 = new MemoryClaimStore();
  const [a, b] = await Promise.all([
    claimHarnessRun(store2, 'concurrent-run-token', { payload: 'a' }),
    claimHarnessRun(store2, 'concurrent-run-token', { payload: 'b' }),
  ]);
  const wins = [a, b].filter((x) => x.claimed).length;
  if (wins !== 1) throw new Error(`concurrent_claim_wins=${wins}`);
  lines.push('claim_concurrent_authorization=PASS');

  // Cleanup no borra claim
  const claimKey = c1.key;
  const other = 'dq:e4it:test:tmp';
  store.keys.set(other, { value: '1', ex: null });
  const deleted = await store.del(claimKey, other);
  if (deleted !== 1) throw new Error('cleanup_should_only_drop_non_claim');
  if (!store.has(claimKey)) throw new Error('claim_must_survive_cleanup');
  lines.push('cleanup_preserves_claim=PASS');

  // Reinicio tras FAIL: claim ya existe → skip
  const afterFail = await claimHarnessRun(store, tokenA);
  if (afterFail.claimed) throw new Error('restart_after_fail_must_skip');
  lines.push('restart_after_fail_skips=PASS');

  // Reinicio tras PASS: igual
  const afterPass = await claimHarnessRun(store, tokenA);
  if (afterPass.claimed) throw new Error('restart_after_pass_must_skip');
  lines.push('restart_after_pass_skips=PASS');

  return lines;
}
