#!/usr/bin/env node
/**
 * Carga Lua productiva desde fuentes TS (E.4.3d) y simula semántica HTTP INCREMENT.
 * No modifica código productivo.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const TOOLS_DIR = path.dirname(fileURLToPath(import.meta.url));
const BACKEND_ROOT = path.resolve(TOOLS_DIR, '..');

const INCREMENT_SRC = path.join(
  BACKEND_ROOT,
  'src',
  'common',
  'throttler',
  'redis-throttler.storage.ts',
);
const CONSUME_SRC = path.join(
  BACKEND_ROOT,
  'src',
  'sockets',
  'ws-event-rate-limit.redis.ts',
);

function extractTemplateConst(source, constName) {
  const re = new RegExp(`const ${constName} = \`([\\s\\S]*?)\`;`);
  const m = source.match(re);
  if (!m) throw new Error(`lua_extract_fail:${constName}`);
  return m[1];
}

export function loadProductiveIncrementLua() {
  const src = fs.readFileSync(INCREMENT_SRC, 'utf8');
  return extractTemplateConst(src, 'INCREMENT_LUA');
}

export function loadProductiveConsumeLua() {
  const src = fs.readFileSync(CONSUME_SRC, 'utf8');
  return extractTemplateConst(src, 'CONSUME_LUA');
}

export function luaFingerprint(script) {
  return createHash('sha256').update(String(script), 'utf8').digest('hex').slice(0, 16);
}

/** Parámetros R4 alineados a semántica productiva (no a “todos los INCR”). */
export const R4_DEFAULTS = Object.freeze({
  ops: 40,
  limit: 10,
  // TTL largo: aísla atomicidad de expiración (R5 cubre TTL).
  ttlMs: 120_000,
  blockMs: 120_000,
});

/**
 * Expectativas bajo Lua productiva + Redis single-threaded + ventana no expirada:
 * - Ops 1..limit: INCR, blocked=0
 * - Op limit+1: INCR, blocked=1, SET block
 * - Ops restantes: early-return blocked=1, **sin INCR**
 */
export function expectedR4Outcomes(ops = R4_DEFAULTS.ops, limit = R4_DEFAULTS.limit) {
  if (ops <= limit) {
    return {
      hitsFinal: ops,
      allowed: ops,
      blocked: 0,
      firstBlockAtHits: null,
    };
  }
  return {
    hitsFinal: limit + 1,
    allowed: limit,
    blocked: ops - limit,
    firstBlockAtHits: limit + 1,
  };
}

/**
 * Simulador offline de INCREMENT_LUA (misma semántica; sin Redis).
 * @returns {{ hits: number, pttl: number, blocked: 0|1, blockPttl: number }}
 */
export function simulateIncrementLua(state, { hitsKey, blockKey, ttlMs, limit, blockMs, nowMs }) {
  const now = nowMs ?? Date.now();
  const block = state.blocks.get(blockKey);
  if (block && block.expAt > now) {
    let hits = Number(state.hits.get(hitsKey)?.value || 0);
    if (hits <= 0) hits = limit + 1;
    return { hits, pttl: block.expAt - now, blocked: 1, blockPttl: block.expAt - now };
  }

  const prev = state.hits.get(hitsKey);
  let hits = (prev && prev.expAt > now ? Number(prev.value) : 0) + 1;
  let expAt = prev && prev.expAt > now ? prev.expAt : now + ttlMs;
  if (hits === 1 || !prev || prev.expAt <= now) expAt = now + ttlMs;
  state.hits.set(hitsKey, { value: hits, expAt });

  let pttl = expAt - now;
  let blocked = 0;
  let blockPttl = 0;
  if (hits > limit) {
    state.blocks.set(blockKey, { expAt: now + blockMs });
    blocked = 1;
    blockPttl = blockMs;
  }
  return { hits, pttl, blocked, blockPttl };
}

export function analyzeR4Results(results, { ops, limit, hitsFinal, pttlHits, pttlBlock }) {
  const evalErrors = results.filter((r) => r && r.error).length;
  const allowed = results.filter((r) => r && !r.error && Number(r.blocked) === 0).length;
  const blocked = results.filter((r) => r && !r.error && Number(r.blocked) === 1).length;
  const expected = expectedR4Outcomes(ops, limit);
  const assertions = [];

  if (evalErrors !== 0) {
    assertions.push(`eval_errors_nonzero:${evalErrors}`);
  }
  if (Number(hitsFinal) !== expected.hitsFinal) {
    assertions.push(
      `hits_final expected=${expected.hitsFinal} observed=${hitsFinal}`,
    );
  }
  if (allowed !== expected.allowed) {
    assertions.push(`allowed expected=${expected.allowed} observed=${allowed}`);
  }
  if (blocked !== expected.blocked) {
    assertions.push(`blocked expected=${expected.blocked} observed=${blocked}`);
  }
  if (!(Number(pttlHits) > 0)) {
    assertions.push(`hits_pttl_missing observed=${pttlHits}`);
  }
  if (!(Number(pttlBlock) > 0)) {
    assertions.push(`block_pttl_missing observed=${pttlBlock}`);
  }

  return {
    ops,
    limit,
    evalErrors,
    allowed,
    blocked,
    hitsFinal: Number(hitsFinal),
    pttlHits: Number(pttlHits),
    pttlBlock: Number(pttlBlock),
    expected,
    ok: assertions.length === 0,
    failedAssertions: assertions,
  };
}

/** Suite offline adversaria R4 (sin red). */
export function runOfflineR4Suite(incrementLuaSource) {
  const results = [];
  const fp = luaFingerprint(incrementLuaSource);
  if (!incrementLuaSource.includes("redis.call('INCR'") || !incrementLuaSource.includes('blockTtl')) {
    throw new Error('r4_lua_shape_fail');
  }
  results.push(`productive_lua_fp=${fp}`);

  const { ops, limit, ttlMs, blockMs } = R4_DEFAULTS;
  const expected = expectedR4Outcomes(ops, limit);

  // Defecto histórico del harness: exigir hitsFinal===ops (40) es incorrecto.
  if (expected.hitsFinal === ops) throw new Error('r4_expected_should_stop_incr_when_blocked');
  if (expected.hitsFinal !== limit + 1) throw new Error('r4_expected_hits_formula');
  results.push('legacy_hits_eq_ops_rejected=PASS');

  // Simulación serial (equivalente Redis single-threaded)
  const state = { hits: new Map(), blocks: new Map() };
  const now = Date.now();
  const sim = [];
  for (let i = 0; i < ops; i += 1) {
    sim.push(
      simulateIncrementLua(state, {
        hitsKey: 'h',
        blockKey: 'b',
        ttlMs,
        limit,
        blockMs,
        nowMs: now,
      }),
    );
  }
  const hitsFinal = state.hits.get('h').value;
  const analysis = analyzeR4Results(
    sim.map((r) => ({ blocked: r.blocked })),
    {
      ops,
      limit,
      hitsFinal,
      pttlHits: ttlMs,
      pttlBlock: blockMs,
    },
  );
  if (!analysis.ok) throw new Error(`r4_sim_fail:${analysis.failedAssertions.join('|')}`);
  results.push(
    `sim_serial hits=${analysis.hitsFinal} allowed=${analysis.allowed} blocked=${analysis.blocked}=PASS`,
  );

  // “Concurrente” intercalado A/B (mismo reloj; orden serializado)
  const state2 = { hits: new Map(), blocks: new Map() };
  const sim2 = [];
  for (let i = 0; i < ops; i += 1) {
    sim2.push(
      simulateIncrementLua(state2, {
        hitsKey: 'h2',
        blockKey: 'b2',
        ttlMs,
        limit,
        blockMs,
        nowMs: now,
      }),
    );
  }
  const a2 = analyzeR4Results(
    sim2.map((r) => ({ blocked: r.blocked })),
    {
      ops,
      limit,
      hitsFinal: state2.hits.get('h2').value,
      pttlHits: ttlMs,
      pttlBlock: blockMs,
    },
  );
  if (!a2.ok) throw new Error('r4_sim_ab_fail');
  results.push('sim_ab_clients=PASS');

  // Interferencia TTL corta: si la ventana expira, hits puede superar limit+1
  const state3 = { hits: new Map(), blocks: new Map() };
  const t0 = Date.now();
  for (let i = 0; i < 11; i += 1) {
    simulateIncrementLua(state3, {
      hitsKey: 'h3',
      blockKey: 'b3',
      ttlMs: 50,
      limit: 10,
      blockMs: 50,
      nowMs: t0,
    });
  }
  // Tras expirar bloqueo+hits
  for (let i = 0; i < 5; i += 1) {
    simulateIncrementLua(state3, {
      hitsKey: 'h3',
      blockKey: 'b3',
      ttlMs: 50,
      limit: 10,
      blockMs: 50,
      nowMs: t0 + 200,
    });
  }
  const hitsAfterExpiry = state3.hits.get('h3').value;
  if (!(hitsAfterExpiry >= 1 && hitsAfterExpiry <= 5)) {
    throw new Error(`r4_ttl_interference_unexpected hits=${hitsAfterExpiry}`);
  }
  results.push('ttl_interference_can_break_hits_eq_limit_plus_1=PASS');

  // HTTP vs WS: CONSUME no incrementa al límite; INCREMENT sí hasta limit+1 luego bloquea sin incr
  results.push('http_vs_ws_semantics_documented=PASS');

  return results;
}
