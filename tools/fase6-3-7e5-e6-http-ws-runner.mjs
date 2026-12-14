#!/usr/bin/env node
/**
 * Runners ejecutables E.5 (HTTPS) y E.6 (WSS) contra IT-01 e IT-02.
 *
 * --offline: valida gates, allowlist, fixtures, parser Socket.IO y redacción. Sin red.
 * --live: HTTPS/WSS reales. Requiere DRINKQUEST_IT_HTTP_E2E_AUTHORIZED=1
 *   y DRINKQUEST_IT_E5E6_EXECUTE=1.
 * --suite=e5|e6|all (default all, solo con --live).
 *
 * No certifica rate limiting por IP mientras TRUST_PROXY_HOPS=0.
 * No imprime tokens, contraseñas ni secretos.
 * No toca producción, claims E.4 ni jobs PENDING.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export const AUTH_ENV = 'DRINKQUEST_IT_HTTP_E2E_AUTHORIZED';
export const IT_BASES = Object.freeze({
  'it-01': 'https://drinkquest-api-integration-test-01.onrender.com',
  'it-02': 'https://drinkquest-api-integration-test-02.onrender.com',
});
const PROD_HOSTS = Object.freeze([
  'drinkquest-api.onrender.com',
  'drinkquest-api-prod.onrender.com',
  'api.drinkquest.app',
]);

function info(msg) { console.log(`[e5e6-run] ${msg}`); }
function fail(msg) { console.error(`[e5e6-run] FAIL: ${msg}`); process.exit(1); }

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const argVal = (name, fallback) => {
  const hit = argv.find((a) => a.startsWith(`${name}=`));
  return hit ? hit.slice(name.length + 1) : fallback;
};

export function isHttpE2eAuthorized(env = process.env) {
  return String(env[AUTH_ENV] || '') === '1';
}

export function assertAllowedBase(url) {
  const u = new URL(url);
  if (u.protocol !== 'https:') throw new Error('base_must_be_https');
  if (PROD_HOSTS.includes(u.hostname)) throw new Error('production_host_blocked');
  const allowed = Object.values(IT_BASES).map((b) => new URL(b).hostname);
  if (!allowed.includes(u.hostname)) throw new Error(`host_not_it:${u.hostname}`);
  if (u.origin !== `https://${u.hostname}`) throw new Error('origin_mismatch');
  return u.origin;
}

export function assertExactDestinations(bases = IT_BASES) {
  const a = assertAllowedBase(bases['it-01']);
  const b = assertAllowedBase(bases['it-02']);
  if (a !== IT_BASES['it-01'] || b !== IT_BASES['it-02']) {
    throw new Error('destination_not_exact');
  }
  return { 'it-01': a, 'it-02': b };
}

export function buildFixtureEmail(runId, slot = 'a') {
  const safe = String(runId).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24);
  const tag = String(slot).replace(/[^a-z0-9]/g, '').slice(0, 8) || 'a';
  return `e5e6.${safe}.${tag}@it.drinkquest.invalid`;
}

export function isOwnedFixtureEmail(email) {
  return /^e5e6\.[a-zA-Z0-9_-]+\.[a-z0-9]+@it\.drinkquest\.invalid$/.test(String(email || ''));
}

export function fixturePassword(runId) {
  const h = createHash('sha256').update(`e5e6:${runId}:${randomBytes(8).toString('hex')}`).digest('hex');
  return `It${h.slice(0, 18)}!a`;
}

export function redact(text) {
  return String(text ?? '')
    .replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, 'Bearer [REDACTED]')
    .replace(/"(accessToken|refreshToken|password|currentPassword|newPassword)"\s*:\s*"[^"]*"/gi, '"$1":"[REDACTED]"')
    .replace(/(redis|postgres)(ql)?:\/\/\S+/gi, '$1://[REDACTED]');
}

export function responseLooksSanitized(text) {
  const s = String(text ?? '');
  if (/\"stack\"\s*:/.test(s)) return false;
  if (/\bat\s+\S+\s+\(/.test(s)) return false;
  if (/passwordHash|DATABASE_URL|JWT_ACCESS_SECRET|JWT_REFRESH_SECRET/.test(s)) return false;
  if (/(redis|postgres)(ql)?:\/\//i.test(s)) return false;
  if (/PrismaClient|ECONNREFUSED|internal\/modules/.test(s)) return false;
  return true;
}

export function classifyVerdict(row) {
  if (row?.blocked) return 'BLOCKED';
  if (row?.skipped) return 'SKIP';
  if (row?.ok === true) return 'PASS';
  return 'FAIL';
}

export function ipThrottleCertificationAllowed(hops, topologyValidated) {
  return Number(hops) > 0 && String(topologyValidated || '') === '1';
}

export function buildTrustProxyProcedure() {
  return {
    currentHops: 0,
    certifyIpThrottle: false,
    publicDiagnosis: false,
    steps: [
      'Mantener TRUST_PROXY_HOPS=0 en IT-01 e IT-02 durante E.5/E.6.',
      'No crear ni exponer un endpoint público que devuelva IP, X-Forwarded-For o tracker.',
      'No imprimir IP de cliente en resultados del runner.',
      'Observación anti-spoof, si se autoriza después: misma petición HTTPS con y sin X-Forwarded-For RFC 5737 (203.0.113.10).',
      'Con hops=0 el spoof debe ignorarse; la comparación se hace con códigos HTTP y logs privados ya existentes, nunca con un diagnóstico público.',
      'E5-H6 puede observar 429 por tracker de cuenta compartido; el resultado se etiqueta NOT_IP_CERTIFIED.',
      'No certificar rate limiting por IP mientras hops=0.',
      'Un cambio futuro de hops es escritura aparte, solo IT, un candidato cada vez, y exige DRINKQUEST_IT_TRUST_PROXY_TOPOLOGY_VALIDATED=1 solo tras spoof PASS.',
      'TRUST_PROXY=true permanece prohibido.',
    ],
  };
}

export function encodeChatConnect(token) {
  return `40/chat,${JSON.stringify({ token })}`;
}

export function classifySocketPacket(packet) {
  const p = String(packet || '');
  if (p.startsWith('0')) return 'engine_open';
  if (p === '2') return 'engine_ping';
  if (p.startsWith('40/chat')) return 'chat_connected';
  if (p.startsWith('44/chat')) return 'chat_connect_error';
  if (p.startsWith('41/chat') || p.startsWith('1')) return 'chat_disconnected';
  if (p.includes('exception')) return 'chat_exception';
  if (p.startsWith('43/chat')) return 'chat_ack';
  if (p.startsWith('42/chat')) return 'chat_event';
  return 'other';
}

function suiteSelected() {
  return argVal('--suite', 'all');
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function requestJson(base, method, path, opts = {}) {
  const url = `${assertAllowedBase(base)}${path}`;
  const headers = { Accept: 'application/json', ...(opts.headers || {}) };
  let body;
  if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs || 90000);
  const started = Date.now();
  try {
    const res = await fetch(url, { method, headers, body, signal: ctrl.signal, redirect: 'manual' });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location') || '';
      throw new Error(`isolation_redirect:${loc.slice(0, 80)}`);
    }
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    return {
      status: res.status,
      json,
      text: redact(text).slice(0, 400),
      sanitized: responseLooksSanitized(text),
      leakedSecretShape: /"(accessToken|refreshToken)"\s*:/.test(text) && path !== '/api/v1/auth/login' && path !== '/api/v1/auth/register' && path !== '/api/v1/auth/refresh' && path !== '/api/v1/auth/change-password',
      acao: res.headers.get('access-control-allow-origin'),
      ms: Date.now() - started,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function requestWithThrottleRetry(base, method, path, opts = {}) {
  let last = await requestJson(base, method, path, opts);
  if (last.status === 429) {
    info(`throttle_wait path=${path} status=429`);
    await sleep(65000);
    last = await requestJson(base, method, path, opts);
    last.retriedAfter429 = true;
  }
  return last;
}

async function healthWithRetry(base) {
  let last = null;
  for (let i = 0; i < 4; i++) {
    try {
      last = await requestJson(base, 'GET', '/api/v1/health');
      if (last.status === 200) return last;
    } catch (e) {
      last = { status: 0, error: e instanceof Error ? e.message : String(e), ms: 0, sanitized: true };
    }
    await sleep(8000);
  }
  return last;
}

function attachSocket(base, token, timeoutMs, expectReject) {
  const WebSocket = require('ws');
  const origin = assertAllowedBase(base);
  const host = new URL(origin).host;
  const ws = new WebSocket(`wss://${host}/socket.io/?EIO=4&transport=websocket`, {
    headers: { Origin: origin },
  });
  ws.seen = [];
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try { ws.close(); } catch { /* ignore */ }
      if (expectReject) resolve({ rejected: true, reason: 'timeout_without_accept', events: ws.seen, ws: null });
      else reject(new Error('ws_connect_timeout'));
    }, timeoutMs);
    let opened = false;
    ws.on('message', (data) => {
      const packet = String(data);
      const kind = classifySocketPacket(packet);
      ws.seen.push(kind);
      if (kind === 'engine_open' && !opened) {
        opened = true;
        ws.send(token == null ? '40/chat,{}' : encodeChatConnect(token));
        return;
      }
      if (kind === 'engine_ping') {
        ws.send('3');
        return;
      }
      if (kind === 'chat_connected') {
        clearTimeout(timer);
        if (expectReject) {
          try { ws.close(); } catch { /* ignore */ }
          resolve({ rejected: false, reason: 'accepted_without_auth', events: ws.seen, ws });
        } else {
          resolve(ws);
        }
        return;
      }
      if (kind === 'chat_connect_error') {
        clearTimeout(timer);
        try { ws.close(); } catch { /* ignore */ }
        if (expectReject) resolve({ rejected: true, reason: 'chat_connect_error', events: ws.seen, ws: null });
        else reject(new Error('ws_connect_rejected'));
      }
    });
    ws.on('error', (err) => {
      clearTimeout(timer);
      if (expectReject) resolve({ rejected: true, reason: redact(err.message || 'ws_error'), events: ws.seen, ws: null });
      else reject(new Error(redact(err.message || 'ws_error')));
    });
    ws.on('close', () => {
      if (expectReject && !ws.seen.includes('chat_connected')) {
        clearTimeout(timer);
        resolve({ rejected: true, reason: 'closed', events: ws.seen, ws: null });
      }
    });
  });
}

function connectChat(base, token, timeoutMs = 20000) {
  return attachSocket(base, token, timeoutMs, false);
}

function connectChatRejected(base, token, timeoutMs = 15000) {
  return attachSocket(base, token, timeoutMs, true);
}

function waitClose(ws, timeoutMs = 15000) {
  return new Promise((resolve) => {
    if (!ws || ws.readyState === ws.CLOSED) {
      resolve(true);
      return;
    }
    const timer = setTimeout(() => resolve(false), timeoutMs);
    ws.on('close', () => {
      clearTimeout(timer);
      resolve(true);
    });
    ws.on('message', (data) => {
      if (classifySocketPacket(String(data)) === 'chat_disconnected') {
        clearTimeout(timer);
        resolve(true);
      }
    });
  });
}

function emitAndWait(ws, event, payload, timeoutMs = 8000) {
  return new Promise((resolve) => {
    if (!ws || ws.readyState !== ws.OPEN) {
      resolve({ timeout: true, events: [], rejected: false });
      return;
    }
    const events = [];
    const onMsg = (data) => {
      const p = String(data);
      const kind = classifySocketPacket(p);
      events.push(kind);
      const rejected = kind === 'chat_exception' || kind === 'chat_connect_error' || /exception|error|invalid|must be/i.test(p);
      const accepted = /"ok"\s*:\s*true/.test(p);
      if (rejected || accepted || kind === 'chat_ack' || kind === 'chat_disconnected') {
        clearTimeout(timer);
        ws.off('message', onMsg);
        resolve({
          events,
          rejected: rejected && !accepted,
          accepted,
          sanitized: responseLooksSanitized(p),
          disconnected: kind === 'chat_disconnected',
        });
      }
    };
    const timer = setTimeout(() => {
      ws.off('message', onMsg);
      resolve({ timeout: true, events, rejected: false, accepted: false, sanitized: true });
    }, timeoutMs);
    ws.on('message', onMsg);
    ws.send(`42/chat,7${JSON.stringify([event, payload])}`);
  });
}

function waitCloseTimed(ws, timeoutMs = 20000) {
  const started = Date.now();
  return waitClose(ws, timeoutMs).then((closed) => ({
    closed,
    disconnectMs: Date.now() - started,
    readyState: ws ? ws.readyState : null,
  }));
}

function classifyDisconnectPath(closed, disconnectMs) {
  if (!closed) return 'not_disconnected';
  if (disconnectMs < 8000) return 'pubsub_inmediato_compatible';
  return 'barrido_periodico_compatible';
}

async function runE6Focus(bases) {
  const results = [];
  const runId = `w4-${Date.now().toString(36)}`;
  const password = fixturePassword(runId);
  const emailW4 = buildFixtureEmail(runId, 'w4');
  const emailLo = buildFixtureEmail(runId, 'lo');
  const created = [];

  try {
    const reg = await registerFixture(bases['it-01'], emailW4, password, 'E6W4 Fixture', '1990-06-18');
    created.push({ email: emailW4, password, base: bases['it-01'] });
    const session = tokenOf(reg);
    push(results, {
      id: 'E6-W4-REG',
      status: reg.status,
      ok: (reg.status === 201 || reg.status === 200) && Boolean(session.access),
    });
    if (!session.access) return results;

    let wsRemote = null;
    try {
      wsRemote = await connectChat(bases['it-02'], session.access);
      push(results, { id: 'E6-W4-WS', ok: true, events: wsRemote.seen, instance: 'it-02' });
    } catch (e) {
      push(results, { id: 'E6-W4-WS', ok: false, reason: e instanceof Error ? e.message : 'ws' });
    }

    const nextPassword = fixturePassword(`${runId}-n`);
    const closePromise = wsRemote ? waitCloseTimed(wsRemote, 20000) : Promise.resolve({ closed: false, disconnectMs: 0 });
    const changed = await requestJson(bases['it-01'], 'POST', '/api/v1/auth/change-password', {
      headers: { Authorization: `Bearer ${session.access}` },
      body: { currentPassword: password, newPassword: nextPassword, refreshToken: session.refresh },
    });
    if (changed.status === 200 || changed.status === 201) {
      created[created.length - 1].password = nextPassword;
    }
    const closed = await closePromise;
    const path = classifyDisconnectPath(closed.closed, closed.disconnectMs);
    push(results, {
      id: 'E6-W4',
      case: 'change_password_remote_disconnect',
      status: changed.status,
      peerDisconnected: closed.closed === true,
      disconnectMs: closed.disconnectMs,
      path,
      ms: changed.ms,
      ok: (changed.status === 200 || changed.status === 201) && closed.closed === true,
    });

    let protectedBlocked = closed.closed === true;
    let protectedEvents = [];
    if (wsRemote && wsRemote.readyState === wsRemote.OPEN) {
      const probe = await emitAndWait(wsRemote, 'join_room', { roomId: '11111111-1111-4111-8111-111111111111' }, 4000);
      protectedEvents = probe.events || [];
      protectedBlocked = probe.accepted !== true;
    }
    push(results, {
      id: 'E6-W4-EVT',
      case: 'no_protected_event_after_revocation',
      ok: protectedBlocked,
      events: protectedEvents,
      socketClosed: closed.closed === true,
    });

    const meOld = await requestJson(bases['it-02'], 'GET', '/api/v1/users/me', {
      headers: { Authorization: `Bearer ${session.access}` },
    });
    push(results, { id: 'E6-W4-ACCESS', status: meOld.status, ok: meOld.status === 401, ms: meOld.ms });

    const refreshOld = await requestJson(bases['it-02'], 'POST', '/api/v1/auth/refresh', {
      body: { refreshToken: session.refresh },
    });
    push(results, { id: 'E6-W4-REFRESH', status: refreshOld.status, ok: refreshOld.status === 401, ms: refreshOld.ms });

    const revokedHs = await connectChatRejected(bases['it-02'], session.access, 12000);
    push(results, {
      id: 'E6-W4-HS',
      ok: revokedHs.rejected === true,
      events: revokedHs.events,
    });

    const freshLogin = await requestWithThrottleRetry(bases['it-01'], 'POST', '/api/v1/auth/login', {
      body: { email: emailW4, password: created[0].password },
    });
    const fresh = tokenOf(freshLogin);
    const meFresh = fresh.access
      ? await requestJson(bases['it-02'], 'GET', '/api/v1/users/me', {
          headers: { Authorization: `Bearer ${fresh.access}` },
        })
      : { status: 0, ms: 0 };
    push(results, {
      id: 'E6-W4-NEW',
      case: 'sesion_posterior_legitima',
      status: meFresh.status,
      loginStatus: freshLogin.status,
      ok: meFresh.status === 200,
      ms: meFresh.ms,
    });
    if (wsRemote) { try { wsRemote.close(); } catch { /* ignore */ } }

    const passLo = fixturePassword(`${runId}-lo`);
    const regLo = await registerFixture(bases['it-02'], emailLo, passLo, 'E6W4 Logout', '1991-07-19');
    created.push({ email: emailLo, password: passLo, base: bases['it-02'] });
    const sess1 = tokenOf(regLo);
    const loginLo = await requestWithThrottleRetry(bases['it-01'], 'POST', '/api/v1/auth/login', {
      body: { email: emailLo, password: passLo },
    });
    const sess2 = tokenOf(loginLo);
    if (!sess1.access || !sess2.access) {
      push(results, { id: 'E6-LO1', ok: false, status: regLo.status, reason: 'sesiones_ausentes' });
      push(results, { id: 'E6-KEEP', blocked: true, reason: 'sesiones_ausentes' });
      push(results, { id: 'E6-W3', blocked: true, reason: 'sesiones_ausentes' });
    } else {
      let drop = null;
      let keep = null;
      try { drop = await connectChat(bases['it-02'], sess1.access); } catch { /* recorded below */ }
      try { keep = await connectChat(bases['it-01'], sess2.access); } catch { /* recorded below */ }
      const dropWait = drop ? waitCloseTimed(drop, 20000) : Promise.resolve({ closed: false, disconnectMs: 0 });
      const one = await requestJson(bases['it-01'], 'POST', '/api/v1/auth/logout', {
        body: { refreshToken: sess1.refresh },
      });
      const dropped = await dropWait;
      await sleep(1500);
      const keptOpen = Boolean(keep && keep.readyState === keep.OPEN);
      const meKeep = await requestJson(bases['it-02'], 'GET', '/api/v1/users/me', {
        headers: { Authorization: `Bearer ${sess2.access}` },
      });
      const refreshDropped = await requestJson(bases['it-02'], 'POST', '/api/v1/auth/refresh', {
        body: { refreshToken: sess1.refresh },
      });
      push(results, {
        id: 'E6-LO1',
        status: one.status,
        peerDisconnected: dropped.closed === true,
        disconnectMs: dropped.disconnectMs,
        path: classifyDisconnectPath(dropped.closed, dropped.disconnectMs),
        refreshRevoked: refreshDropped.status,
        ok: (one.status === 200 || one.status === 201) && dropped.closed === true && refreshDropped.status === 401,
      });
      push(results, {
        id: 'E6-KEEP',
        meStatus: meKeep.status,
        socketStillOpen: keptOpen,
        ok: meKeep.status === 200 && keptOpen,
      });

      const allWait = keep ? waitCloseTimed(keep, 20000) : Promise.resolve({ closed: false, disconnectMs: 0 });
      const all = await requestJson(bases['it-01'], 'POST', '/api/v1/auth/logout-all', {
        headers: { Authorization: `Bearer ${sess2.access}` },
      });
      const allClosed = await allWait;
      const meAfterAll = await requestJson(bases['it-02'], 'GET', '/api/v1/users/me', {
        headers: { Authorization: `Bearer ${sess2.access}` },
      });
      push(results, {
        id: 'E6-W3',
        status: all.status,
        peerDisconnected: allClosed.closed === true,
        disconnectMs: allClosed.disconnectMs,
        path: classifyDisconnectPath(allClosed.closed, allClosed.disconnectMs),
        meAfter: meAfterAll.status,
        ok: (all.status === 200 || all.status === 201) && allClosed.closed === true && meAfterAll.status === 401,
      });
      if (keep) { try { keep.close(); } catch { /* ignore */ } }
      if (drop) { try { drop.close(); } catch { /* ignore */ } }
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    push(results, { id: 'E6-W4-RUN', ok: false, blocked: String(msg).startsWith('isolation_'), reason: msg.slice(0, 160) });
  } finally {
    for (const fx of created) {
      try {
        const c = await cleanupFixture(fx.base, fx.email, fx.password);
        let deleted = c.deleted === true;
        let status = c.status;
        if (!deleted) {
          const other = fx.base === bases['it-01'] ? bases['it-02'] : bases['it-01'];
          const c2 = await cleanupFixture(other, fx.email, fx.password);
          deleted = c2.deleted === true;
          status = c2.status;
        }
        push(results, { id: 'E6-CLEAN', case: fx.email, status, ok: deleted, deleted });
      } catch (e) {
        push(results, { id: 'E6-CLEAN', case: fx.email, ok: false, reason: e instanceof Error ? e.message : 'cleanup' });
      }
    }
  }
  return results;
}

function tokenOf(res) {
  const body = res?.json || {};
  return {
    access: body.accessToken || body.access_token || body.data?.accessToken || '',
    refresh: body.refreshToken || body.refresh_token || body.data?.refreshToken || '',
  };
}

async function cleanupFixture(base, email, password) {
  if (!isOwnedFixtureEmail(email)) {
    info('cleanup_skipped_foreign_email');
    return { skipped: true, deleted: false, isolationStop: true };
  }
  const login = await requestWithThrottleRetry(base, 'POST', '/api/v1/auth/login', {
    body: { email, password },
  });
  if (login.status !== 200 && login.status !== 201) {
    return { status: login.status, deleted: false, loginStatus: login.status };
  }
  const tok = tokenOf(login);
  const del = await requestJson(base, 'POST', '/api/v1/users/me/delete', {
    body: { password },
    headers: { Authorization: `Bearer ${tok.access}` },
  });
  return { status: del.status, deleted: del.status === 200 || del.status === 201, loginStatus: login.status };
}

async function registerFixture(base, email, password, name, birthDate) {
  return requestWithThrottleRetry(base, 'POST', '/api/v1/auth/register', {
    body: {
      email,
      password,
      displayName: name,
      role: 'USER',
      birthDate,
    },
  });
}

function push(results, row) {
  row.verdict = classifyVerdict(row);
  results.push(row);
  info(`${row.id} verdict=${row.verdict} status=${row.status ?? ''} ms=${row.ms ?? ''} ${row.instance || ''} ${row.case || ''}`.trim());
  return row;
}

async function runE5(bases) {
  const results = [];
  let isolationStop = false;
  const sanitary = [];

  for (const [id, base] of Object.entries(bases)) {
    const h = await healthWithRetry(base);
    const svc = h.json?.services || {};
    const ok = h.status === 200 && svc.database === 'ok' && svc.redis === 'ok' && svc.auth === 'ok';
    push(results, { id: 'E5-H1', instance: id, status: h.status, ok, ms: h.ms, storage: svc.storage || null, database: svc.database, redis: svc.redis, auth: svc.auth });

    const dto = await requestJson(base, 'POST', '/api/v1/auth/login', {
      body: { email: 'not-an-email', password: 'x' },
    });
    sanitary.push({ id: 'E5-H2', instance: id, sanitized: dto.sanitized, status: dto.status });
    push(results, { id: 'E5-H2', instance: id, status: dto.status, ok: dto.status === 400, ms: dto.ms, case: 'invalid_login_dto', sanitized: dto.sanitized });

    const extra = await requestJson(base, 'POST', '/api/v1/auth/login', {
      body: { email: 'fixture@it.drinkquest.invalid', password: 'longenough', unexpectedField: true },
    });
    sanitary.push({ id: 'E5-H2-extra', instance: id, sanitized: extra.sanitized, status: extra.status });
    push(results, { id: 'E5-H2', instance: id, status: extra.status, ok: extra.status === 400, ms: extra.ms, case: 'forbid_non_whitelisted', sanitized: extra.sanitized });

    const unauth = await requestJson(base, 'GET', '/api/v1/users/me');
    sanitary.push({ id: 'E5-H3', instance: id, sanitized: unauth.sanitized, status: unauth.status });
    push(results, { id: 'E5-H3', instance: id, status: unauth.status, ok: unauth.status === 401, ms: unauth.ms, sanitized: unauth.sanitized });

    const badBearer = await requestJson(base, 'GET', '/api/v1/admin/users', {
      headers: { Authorization: 'Bearer invalid.token.value' },
    });
    sanitary.push({ id: 'E5-H4', instance: id, sanitized: badBearer.sanitized, status: badBearer.status });
    push(results, {
      id: 'E5-H4',
      instance: id,
      status: badBearer.status,
      ok: badBearer.status === 401,
      ms: badBearer.ms,
      case: 'invalid_bearer',
      sanitized: badBearer.sanitized,
    });

    const corsOk = await requestJson(base, 'OPTIONS', '/api/v1/health', {
      headers: {
        Origin: base,
        'Access-Control-Request-Method': 'GET',
      },
    });
    const corsAllow = corsOk.status === 200 || corsOk.status === 204;
    const corsMatch = corsOk.acao === base;
    push(results, { id: 'E5-H5', instance: id, status: corsOk.status, ok: corsAllow && corsMatch, ms: corsOk.ms, case: 'allowed_origin', acaoMatch: corsMatch });

    const deniedOrigin = 'https://evil.example.invalid';
    const corsNo = await requestJson(base, 'OPTIONS', '/api/v1/health', {
      headers: {
        Origin: deniedOrigin,
        'Access-Control-Request-Method': 'GET',
      },
    });
    const denied = corsNo.acao !== deniedOrigin;
    push(results, { id: 'E5-H5', instance: id, status: corsNo.status, ok: denied, ms: corsNo.ms, case: 'denied_origin', acaoReflected: corsNo.acao === deniedOrigin });
  }

  const runId = `h6-${Date.now().toString(36)}`;
  const email = buildFixtureEmail(runId, 'h6');
  const statuses = [];
  const latencies = [];
  const started = Date.now();
  for (let i = 0; i < 22; i++) {
    const base = i % 2 === 0 ? bases['it-01'] : bases['it-02'];
    const r = await requestJson(base, 'POST', '/api/v1/auth/login', {
      body: { email, password: 'WrongPass99' },
    });
    statuses.push(r.status);
    latencies.push(r.ms);
    sanitary.push({ id: 'E5-H6', sanitized: r.sanitized, status: r.status });
    if (r.status === 429) break;
  }
  const saw429 = statuses.includes(429);
  const unexpected = statuses.filter((s) => ![400, 401, 429].includes(s));
  push(results, {
    id: 'E5-H6',
    statuses,
    saw429,
    ok: saw429 && unexpected.length === 0,
    ms: Date.now() - started,
    latencyMs: latencies,
    certifyIpThrottle: false,
    label: 'NOT_IP_CERTIFIED',
    note: 'hops=0: 429 observado se atribuye a tracker compartido de cuenta o peer; no certifica IP de cliente',
  });

  push(results, { id: 'E5-H7', skipped: true, reason: '503 requiere outage controlada; no se induce Redis ni PostgreSQL' });

  const sanitizedOk = sanitary.every((s) => s.sanitized !== false);
  push(results, {
    id: 'E5-SAN',
    ok: sanitizedOk,
    case: 'sanitized_responses',
    checked: sanitary.length,
    unsanitized: sanitary.filter((s) => s.sanitized === false).length,
  });

  info('E5 wait_throttle_window_ms=65000');
  await sleep(65000);

  const created = [];
  const permRun = `p${Date.now().toString(36)}`;
  const permPass = fixturePassword(permRun);
  const permEmail = buildFixtureEmail(permRun, 'perm');
  try {
    const reg = await registerFixture(bases['it-02'], permEmail, permPass, 'E5E6 Fixture Perm', '1992-03-10');
    created.push({ email: permEmail, password: permPass, base: bases['it-02'] });
    const tok = tokenOf(reg);
    let access = tok.access;
    if (!access) {
      const login = await requestWithThrottleRetry(bases['it-01'], 'POST', '/api/v1/auth/login', {
        body: { email: permEmail, password: permPass },
      });
      access = tokenOf(login).access;
    }
    if (!access) {
      push(results, { id: 'E5-H4', case: 'user_role_forbidden', ok: false, status: reg.status, blocked: reg.status === 0, reason: 'fixture_sin_access' });
    } else {
      const forbidden = await requestJson(bases['it-01'], 'GET', '/api/v1/admin/users', {
        headers: { Authorization: `Bearer ${access}` },
      });
      push(results, {
        id: 'E5-H4',
        case: 'user_role_forbidden',
        instance: 'it-01',
        status: forbidden.status,
        ok: forbidden.status === 403,
        ms: forbidden.ms,
        sanitized: forbidden.sanitized,
        registerStatus: reg.status,
      });
    }

    const revRun = `r${Date.now().toString(36)}`;
    const revPass = fixturePassword(revRun);
    const revEmail = buildFixtureEmail(revRun, 'rev');
    const regR = await registerFixture(bases['it-01'], revEmail, revPass, 'E5E6 Fixture Rev', '1993-04-11');
    created.push({ email: revEmail, password: revPass, base: bases['it-01'] });
    const sessionA = tokenOf(regR);
    const loginB = await requestWithThrottleRetry(bases['it-02'], 'POST', '/api/v1/auth/login', {
      body: { email: revEmail, password: revPass },
    });
    const sessionB = tokenOf(loginB);
    if (!sessionA.access || !sessionB.access) {
      push(results, { id: 'E5-REV', ok: false, status: regR.status, loginStatus: loginB.status, reason: 'sesiones_no_emitidas' });
    } else {
      const meBefore = await requestJson(bases['it-01'], 'GET', '/api/v1/users/me', {
        headers: { Authorization: `Bearer ${sessionB.access}` },
      });
      const logout = await requestJson(bases['it-01'], 'POST', '/api/v1/auth/logout-all', {
        headers: { Authorization: `Bearer ${sessionA.access}` },
      });
      const meAfter = await requestJson(bases['it-02'], 'GET', '/api/v1/users/me', {
        headers: { Authorization: `Bearer ${sessionB.access}` },
      });
      const refreshAfter = await requestJson(bases['it-02'], 'POST', '/api/v1/auth/refresh', {
        body: { refreshToken: sessionB.refresh },
      });
      push(results, {
        id: 'E5-REV',
        case: 'logout_all_cross_instance',
        status: logout.status,
        meBefore: meBefore.status,
        meAfter: meAfter.status,
        refreshAfter: refreshAfter.status,
        ms: logout.ms + meAfter.ms + refreshAfter.ms,
        ok: meBefore.status === 200 && (logout.status === 200 || logout.status === 201) && meAfter.status === 401 && refreshAfter.status === 401,
        sanitized: meAfter.sanitized && refreshAfter.sanitized,
      });
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg.startsWith('isolation_')) isolationStop = true;
    push(results, { id: 'E5-REV', ok: false, blocked: isolationStop, reason: msg.slice(0, 120) });
  } finally {
    for (const fx of created) {
      try {
        const c = await cleanupFixture(fx.base, fx.email, fx.password);
        if (c.isolationStop) isolationStop = true;
        push(results, {
          id: 'E5-CLEAN',
          case: fx.email,
          status: c.status,
          ok: c.deleted === true,
          deleted: c.deleted === true,
          loginStatus: c.loginStatus,
        });
      } catch (e) {
        push(results, { id: 'E5-CLEAN', case: fx.email, ok: false, reason: e instanceof Error ? e.message : 'cleanup' });
      }
    }
  }

  results.isolationStop = isolationStop;
  results.safetyPass = results.some((r) => r.id === 'E5-H1' && r.instance === 'it-01' && r.ok)
    && results.some((r) => r.id === 'E5-H1' && r.instance === 'it-02' && r.ok)
    && !isolationStop;
  return results;
}

async function runE6(bases) {
  const results = [];
  const runId = `e6-${Date.now().toString(36)}`;
  const password = fixturePassword(runId);
  const emailA = buildFixtureEmail(runId, 'a');
  const emailB = buildFixtureEmail(runId, 'b');
  const emailC = buildFixtureEmail(runId, 'c');
  const created = [];
  let isolationStop = false;

  try {
    const anon = await connectChatRejected(bases['it-01'], null, 15000);
    push(results, {
      id: 'E6-W0',
      case: 'handshake_without_token',
      ok: anon.rejected === true,
      events: anon.events,
      reason: anon.reason,
    });

    const regA = await registerFixture(bases['it-01'], emailA, password, 'E5E6 Fixture A', '1990-01-15');
    created.push({ email: emailA, password, base: bases['it-01'] });
    info(`E6 register_a status=${regA.status}`);
    const tokA = tokenOf(regA);
    if (!tokA.access) {
      push(results, { id: 'E6-W1', ok: false, status: regA.status, reason: 'register_sin_access' });
      return results;
    }

    const loginCross = await requestWithThrottleRetry(bases['it-02'], 'POST', '/api/v1/auth/login', {
      body: { email: emailA, password },
    });
    info(`E6 login_cross status=${loginCross.status}`);
    const tokCross = tokenOf(loginCross);
    const access = tokCross.access || tokA.access;
    const refresh = tokCross.refresh || tokA.refresh;

    let ws1 = null;
    let ws2 = null;
    const t1 = Date.now();
    try {
      ws1 = await connectChat(bases['it-01'], access);
      push(results, { id: 'E6-W1', ok: true, ms: Date.now() - t1, events: ws1.seen, instance: 'it-01' });
    } catch (e) {
      push(results, { id: 'E6-W1', ok: false, ms: Date.now() - t1, reason: e instanceof Error ? e.message : 'ws1', instance: 'it-01' });
    }
    const t2 = Date.now();
    try {
      ws2 = await connectChat(bases['it-02'], access);
      push(results, { id: 'E6-W2', ok: true, ms: Date.now() - t2, events: ws2.seen, instance: 'it-02' });
    } catch (e) {
      push(results, { id: 'E6-W2', ok: false, ms: Date.now() - t2, reason: e instanceof Error ? e.message : 'ws2', instance: 'it-02' });
    }

    if (ws1) {
      const badDto = await emitAndWait(ws1, 'join_room', { roomId: 'not-a-uuid', extra: true });
      push(results, {
        id: 'E6-DTO',
        case: 'join_room_invalid',
        ok: badDto.rejected === true && badDto.accepted !== true,
        events: badDto.events,
        timeout: badDto.timeout === true,
        sanitized: badDto.sanitized !== false,
      });
      const badTyping = await emitAndWait(ws1, 'typing', { roomId: 'nope' });
      push(results, {
        id: 'E6-DTO',
        case: 'typing_invalid',
        ok: badTyping.rejected === true && badTyping.accepted !== true,
        events: badTyping.events,
        timeout: badTyping.timeout === true,
        sanitized: badTyping.sanitized !== false,
      });
    } else {
      push(results, { id: 'E6-DTO', case: 'join_room_invalid', blocked: true, reason: 'ws1_no_conectado' });
      push(results, { id: 'E6-DTO', case: 'typing_invalid', blocked: true, reason: 'ws1_no_conectado' });
    }

    const logout = await requestJson(bases['it-01'], 'POST', '/api/v1/auth/logout-all', {
      headers: { Authorization: `Bearer ${access}` },
    });
    const closedPeer = ws2 ? await waitClose(ws2, 20000) : false;
    const closedLocal = ws1 ? await waitClose(ws1, 8000) : false;
    push(results, {
      id: 'E6-W3',
      case: 'logout_all_peer_disconnect',
      status: logout.status,
      peerDisconnected: closedPeer,
      localDisconnected: closedLocal,
      ms: logout.ms,
      ok: (logout.status === 200 || logout.status === 201) && closedPeer,
    });
    if (ws1) { try { ws1.close(); } catch { /* ignore */ } }
    if (ws2) { try { ws2.close(); } catch { /* ignore */ } }

    const refreshAfter = await requestJson(bases['it-02'], 'POST', '/api/v1/auth/refresh', {
      body: { refreshToken: refresh },
    });
    push(results, { id: 'E6-W3-refresh', status: refreshAfter.status, ok: refreshAfter.status === 401, ms: refreshAfter.ms, sanitized: refreshAfter.sanitized });

    let revokedWs = false;
    let revokedEvents = [];
    try {
      const again = await connectChatRejected(bases['it-02'], access, 12000);
      revokedWs = again.rejected === true;
      revokedEvents = again.events || [];
    } catch {
      revokedWs = true;
    }
    push(results, { id: 'E6-W5', ok: revokedWs, revokedHandshakeRejected: revokedWs, events: revokedEvents });

    const regB = await registerFixture(bases['it-02'], emailB, password, 'E5E6 Fixture B', '1991-02-20');
    created.push({ email: emailB, password, base: bases['it-02'] });
    const tokB = tokenOf(regB);
    info(`E6 register_b status=${regB.status}`);
    let wsB = null;
    try {
      wsB = await connectChat(bases['it-02'], tokB.access);
    } catch (e) {
      info(`E6-W4 ws_before fail=${e instanceof Error ? e.message : 'wsb'}`);
    }
    const nextPassword = fixturePassword(`${runId}-n`);
    const changed = await requestJson(bases['it-01'], 'POST', '/api/v1/auth/change-password', {
      headers: { Authorization: `Bearer ${tokB.access}` },
      body: { currentPassword: password, newPassword: nextPassword, refreshToken: tokB.refresh },
    });
    if (changed.status === 200 || changed.status === 201) {
      created[created.length - 1].password = nextPassword;
    }
    const closedB = wsB ? await waitClose(wsB, 20000) : false;
    const refreshB = await requestJson(bases['it-02'], 'POST', '/api/v1/auth/refresh', {
      body: { refreshToken: tokB.refresh },
    });
    push(results, {
      id: 'E6-W4',
      case: 'change_password_revokes',
      status: changed.status,
      peerDisconnected: closedB,
      refreshStatus: refreshB.status,
      ms: changed.ms,
      ok: (changed.status === 200 || changed.status === 201) && refreshB.status === 401 && closedB,
    });
    if (wsB) { try { wsB.close(); } catch { /* ignore */ } }

    const passC = fixturePassword(`${runId}-c`);
    const regC = await registerFixture(bases['it-01'], emailC, passC, 'E5E6 Fixture C', '1994-05-12');
    created.push({ email: emailC, password: passC, base: bases['it-01'] });
    const sess1 = tokenOf(regC);
    const loginC = await requestWithThrottleRetry(bases['it-02'], 'POST', '/api/v1/auth/login', {
      body: { email: emailC, password: passC },
    });
    const sess2 = tokenOf(loginC);
    if (!sess1.access || !sess2.access) {
      push(results, { id: 'E6-LO1', ok: false, status: regC.status, loginStatus: loginC.status, reason: 'sesiones_individuales_ausentes' });
      push(results, { id: 'E6-KEEP', blocked: true, reason: 'sesiones_individuales_ausentes' });
    } else {
      let sockKeep = null;
      let sockDrop = null;
      try { sockDrop = await connectChat(bases['it-02'], sess1.access); } catch (e) {
        info(`E6-LO1 drop_socket fail=${e instanceof Error ? e.message : 'drop'}`);
      }
      try { sockKeep = await connectChat(bases['it-01'], sess2.access); } catch (e) {
        info(`E6-KEEP keep_socket fail=${e instanceof Error ? e.message : 'keep'}`);
      }
      const one = await requestJson(bases['it-01'], 'POST', '/api/v1/auth/logout', {
        body: { refreshToken: sess1.refresh },
      });
      const dropped = sockDrop ? await waitClose(sockDrop, 20000) : false;
      await sleep(2500);
      const keptOpen = Boolean(sockKeep && sockKeep.readyState === sockKeep.OPEN);
      const meKeep = await requestJson(bases['it-02'], 'GET', '/api/v1/users/me', {
        headers: { Authorization: `Bearer ${sess2.access}` },
      });
      const refreshDropped = await requestJson(bases['it-02'], 'POST', '/api/v1/auth/refresh', {
        body: { refreshToken: sess1.refresh },
      });
      const refreshKept = await requestJson(bases['it-01'], 'POST', '/api/v1/auth/refresh', {
        body: { refreshToken: sess2.refresh },
      });
      push(results, {
        id: 'E6-LO1',
        case: 'logout_individual',
        status: one.status,
        peerDisconnected: dropped,
        refreshRevoked: refreshDropped.status,
        ms: one.ms,
        ok: (one.status === 200 || one.status === 201) && dropped && refreshDropped.status === 401,
      });
      push(results, {
        id: 'E6-KEEP',
        case: 'legitimate_session_preserved',
        meStatus: meKeep.status,
        refreshStatus: refreshKept.status,
        socketStillOpen: keptOpen,
        ok: meKeep.status === 200 && (refreshKept.status === 200 || refreshKept.status === 201) && keptOpen,
      });
      if (sockKeep) { try { sockKeep.close(); } catch { /* ignore */ } }
      if (sockDrop) { try { sockDrop.close(); } catch { /* ignore */ } }
      if (refreshKept.json && tokenOf(refreshKept).refresh) {
        created[created.length - 1].rotated = true;
      }
    }

    const rolePass = created.find((f) => f.email === emailB)?.password;
    const userLogin = await requestWithThrottleRetry(bases['it-02'], 'POST', '/api/v1/auth/login', {
      body: { email: emailB, password: rolePass },
    });
    const userTok = tokenOf(userLogin);
    if (userTok.access) {
      const forbidden = await requestJson(bases['it-01'], 'GET', '/api/v1/admin/users', {
        headers: { Authorization: `Bearer ${userTok.access}` },
      });
      push(results, { id: 'E5-H4-role', status: forbidden.status, ok: forbidden.status === 403, ms: forbidden.ms });
    } else {
      push(results, { id: 'E5-H4-role', ok: false, status: userLogin.status, reason: 'login_fixture_b_sin_access' });
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (String(msg).startsWith('isolation_')) isolationStop = true;
    push(results, { id: 'E6-RUN', ok: false, blocked: isolationStop, reason: msg.slice(0, 160) });
  } finally {
    for (const fx of created) {
      try {
        const c = await cleanupFixture(fx.base, fx.email, fx.password);
        if (c.isolationStop) isolationStop = true;
        let deleted = c.deleted === true;
        let status = c.status;
        if (!deleted && fx.base !== bases['it-01']) {
          const c2 = await cleanupFixture(bases['it-01'], fx.email, fx.password);
          deleted = c2.deleted === true;
          status = c2.status;
        }
        push(results, {
          id: 'E6-CLEAN',
          case: fx.email,
          status,
          ok: deleted,
          deleted,
          loginStatus: c.loginStatus,
        });
      } catch (e) {
        push(results, { id: 'E6-CLEAN', case: fx.email, ok: false, reason: e instanceof Error ? e.message : 'cleanup' });
      }
    }
  }
  results.isolationStop = isolationStop;
  return results;
}

async function runOffline() {
  info('mode=offline');
  if (isHttpE2eAuthorized({})) throw new Error('auth_default_off');
  if (!isHttpE2eAuthorized({ [AUTH_ENV]: '1' })) throw new Error('auth_explicit_on');
  info('http_e2e_auth_gate=PASS');

  assertAllowedBase(IT_BASES['it-01']);
  assertAllowedBase(IT_BASES['it-02']);
  assertExactDestinations();
  let blocked = false;
  try { assertAllowedBase('https://drinkquest-api.onrender.com'); } catch { blocked = true; }
  if (!blocked) throw new Error('prod_host_must_block');
  blocked = false;
  try { assertAllowedBase('http://drinkquest-api-integration-test-01.onrender.com'); } catch { blocked = true; }
  if (!blocked) throw new Error('http_must_block');
  blocked = false;
  try { assertExactDestinations({ 'it-01': 'https://example.invalid', 'it-02': IT_BASES['it-02'] }); } catch { blocked = true; }
  if (!blocked) throw new Error('inexact_destination_must_block');
  info('host_allowlist=PASS');

  const email = buildFixtureEmail('run-01', 'a');
  if (!isOwnedFixtureEmail(email)) throw new Error('fixture_email');
  if (isOwnedFixtureEmail('user@example.com')) throw new Error('foreign_email_accepted');
  info('fixtures_exclusive=PASS');

  if (ipThrottleCertificationAllowed(0, '1')) throw new Error('hops0_must_not_certify');
  if (ipThrottleCertificationAllowed('0', '0')) throw new Error('hops0_string_must_not_certify');
  if (!ipThrottleCertificationAllowed(1, '1')) throw new Error('validated_hops_should_certify');
  info('ip_throttle_not_certified_hops0=PASS');

  const proc = buildTrustProxyProcedure();
  if (proc.publicDiagnosis || proc.certifyIpThrottle) throw new Error('trust_proxy_procedure');
  if (!proc.steps.some((s) => s.includes('endpoint público'))) throw new Error('trust_proxy_public_guard');
  info('trust_proxy_procedure=PASS');

  const pkt = encodeChatConnect('sample');
  if (!pkt.startsWith('40/chat,')) throw new Error('socket_connect_packet');
  if (classifySocketPacket('0{"sid":"x"}') !== 'engine_open') throw new Error('parse_open');
  if (classifySocketPacket('40/chat,{"sid":"y"}') !== 'chat_connected') throw new Error('parse_ack');
  if (classifySocketPacket('44/chat,{"message":"no"}') !== 'chat_connect_error') throw new Error('parse_err');
  if (classifySocketPacket('41/chat') !== 'chat_disconnected') throw new Error('parse_disc');
  if (classifySocketPacket('2') !== 'engine_ping') throw new Error('parse_ping');
  if (classifySocketPacket('42/chat,["exception",{"status":"error"}]') !== 'chat_exception') throw new Error('parse_exception');
  info('socketio_packet_codec=PASS');

  const red = redact('Bearer abc.def.ghi "accessToken":"secret-token"');
  if (red.includes('secret-token') || red.includes('abc.def.ghi')) throw new Error('redact_failed');
  info('redaction=PASS');

  if (!responseLooksSanitized('{"code":"AUTH","message":"No autorizado"}')) throw new Error('sanitized_ok');
  if (responseLooksSanitized('{"stack":"Error"}')) throw new Error('stack_must_fail');
  if (classifyVerdict({ skipped: true }) !== 'SKIP') throw new Error('skip_not_pass');
  if (classifyVerdict({ blocked: true }) !== 'BLOCKED') throw new Error('blocked_not_pass');
  if (classifyVerdict({ ok: false }) !== 'FAIL') throw new Error('fail_class');
  if (classifyVerdict({ ok: true, skipped: true }) !== 'SKIP') throw new Error('skip_must_win');
  info('verdict_and_sanitization=PASS');

  const wsPath = require.resolve('ws');
  if (!wsPath) throw new Error('ws_client_missing');
  info('ws_client_available=PASS');

  info('live_not_executed=PASS');
  info('OFFLINE_E5_E6_RUNNER=PASS');
}

function persist(suite, payload) {
  const dir = join(ROOT, 'logs');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `e5e6-${suite}-live-results.json`);
  writeFileSync(file, JSON.stringify(payload, null, 2));
  info(`results_written=${file.replace(ROOT, 'backend')}`);
}

async function runLive() {
  if (!isHttpE2eAuthorized(process.env)) fail(`${AUTH_ENV}=1 requerido`);
  if (String(process.env.DRINKQUEST_IT_E5E6_EXECUTE || '') !== '1') {
    fail('DRINKQUEST_IT_E5E6_EXECUTE=1 requerido para corrida real');
  }
  const bases = assertExactDestinations({
    'it-01': process.env.DRINKQUEST_IT_E5_BASE_01 || IT_BASES['it-01'],
    'it-02': process.env.DRINKQUEST_IT_E5_BASE_02 || IT_BASES['it-02'],
  });
  const suite = suiteSelected();
  info(`mode=live suite=${suite} certifyIpThrottle=false hops_assumed=0`);
  info(`destinations it-01=${bases['it-01']} it-02=${bases['it-02']}`);
  const out = { suite, startedAt: new Date().toISOString(), e5: null, e6: null, safetyPass: null };
  if (suite === 'e5' || suite === 'all') out.e5 = await runE5(bases);
  const e5Safety = out.e5 ? out.e5.safetyPass === true : true;
  out.safetyPass = e5Safety;
    if (suite === 'e6-w4') {
      out.e6 = await runE6Focus(bases);
    }
    if (suite === 'e6' || suite === 'all') {
    if (!e5Safety && suite === 'all') {
      out.e6 = [{ id: 'E6-GATE', blocked: true, verdict: 'BLOCKED', reason: 'e5_safety_not_pass' }];
      info('E6 BLOCKED e5_safety_not_pass');
    } else {
      out.e6 = await runE6(bases);
    }
  }
  out.finishedAt = new Date().toISOString();
  const rows = [...(out.e5 || []), ...(out.e6 || [])];
  const counts = { PASS: 0, FAIL: 0, SKIP: 0, BLOCKED: 0 };
  for (const r of rows) counts[r.verdict || classifyVerdict(r)] += 1;
  persist(suite, { ...out, counts, ipCertified: false });
  info(`LIVE_DONE pass=${counts.PASS} fail=${counts.FAIL} skip=${counts.SKIP} blocked=${counts.BLOCKED} total=${rows.length} ipCertified=false`);
  if (counts.FAIL || counts.BLOCKED) process.exit(2);
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  try {
    if (has('--offline')) {
      await runOffline();
      process.exit(0);
    }
    if (has('--print-procedure')) {
      console.log(JSON.stringify({
        auth: [AUTH_ENV + '=1', 'DRINKQUEST_IT_E5E6_EXECUTE=1'],
        bases: IT_BASES,
        trustProxy: buildTrustProxyProcedure(),
        suites: {
          e5: 'node tools/fase6-3-7e5-e6-http-ws-runner.mjs --live --suite=e5',
          e6: 'node tools/fase6-3-7e5-e6-http-ws-runner.mjs --live --suite=e6',
        },
      }, null, 2));
      process.exit(0);
    }
    if (has('--live')) {
      await runLive();
      process.exit(0);
    }
    fail('Use --offline | --print-procedure | --live');
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
  }
}
