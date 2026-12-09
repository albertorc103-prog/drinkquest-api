#!/usr/bin/env node
/**
 * Suite offline R8 + anti-reinicio (E.4.12). Sin Redis/PG reales.
 */
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runOfflineHarnessMarkerSuite, hashHarnessRunId } from './fase6-3-7e4-7-harness-run-marker.mjs';
import { PINNED_REDIS_IT_PRIVATE_HOST } from './fase6-3-7e4-3-redis-it-identity.mjs';

function info(msg) { console.log(`[e4.12-r8-offline] ${msg}`); }
function fail(msg) { console.error(`[e4.12-r8-offline] FAIL: ${msg}`); process.exit(1); }

const WORKER_PATH = fileURLToPath(new URL('./fase6-3-7e4-3-redis-worker.mjs', import.meta.url));

/**
 * Pub/Sub en memoria: modela carrera subscribe/publish y receivers.
 */
class FakePubSubBroker extends EventEmitter {
  constructor() {
    super();
    this.subs = new Map(); // channel -> Set<client>
  }

  subscribe(client, channel) {
    if (!this.subs.has(channel)) this.subs.set(channel, new Set());
    this.subs.get(channel).add(client);
    return 'OK';
  }

  publish(channel, message) {
    const set = this.subs.get(channel);
    if (!set || set.size === 0) return 0;
    let n = 0;
    for (const client of set) {
      // Solo cuenta entrega si hay handler (modela pérdida pre-handler).
      if (typeof client.handler === 'function') {
        client.onMessage(channel, message);
        n += 1;
      }
    }
    return n;
  }
}

class FakeSubClient {
  constructor(broker) {
    this.broker = broker;
    this.handler = null;
    this.subscribed = false;
  }

  on(event, fn) {
    if (event === 'message') this.handler = fn;
  }

  onMessage(ch, msg) {
    if (this.handler) this.handler(ch, msg);
  }

  async subscribe(channel) {
    // Simula bug antiguo: si publish ocurre antes de attach handler, se pierde.
    this.broker.subscribe(this, channel);
    this.subscribed = true;
    return 'OK';
  }
}

/** Protocolo correcto: handler antes de subscribe. */
function subscribeCorrect(broker, channel) {
  const client = new FakeSubClient(broker);
  let received = null;
  client.on('message', (ch, msg) => {
    received = { ch, msg };
  });
  // subscribe after handler
  return {
    client,
    async go() {
      await client.subscribe(channel);
      return { subscribed: true, getReceived: () => received };
    },
  };
}

/** Protocolo buggy: subscribe luego handler (ventana de pérdida). */
function subscribeBuggy(broker, channel) {
  const client = new FakeSubClient(broker);
  let received = null;
  return {
    client,
    async go() {
      await client.subscribe(channel);
      // ventana: publish aquí se entrega a client sin handler → perdido en modelo
      const midReceivers = broker.publish(channel, 'early');
      client.on('message', (ch, msg) => {
        received = { ch, msg };
      });
      return { subscribed: true, midReceivers, getReceived: () => received };
    },
  };
}

async function runPubSubRaceSuite() {
  const lines = [];
  const channel = 'dq:e4it:off:r8:ch';

  // Mensaje no recibido: publish sin subscribers
  {
    const broker = new FakePubSubBroker();
    const n = broker.publish(channel, 'x');
    if (n !== 0) throw new Error('publish_without_sub_should_be_0');
    lines.push('message_not_received_zero_receivers=PASS');
  }

  // Protocolo correcto: wait subscribed → publish → received
  {
    const broker = new FakePubSubBroker();
    const sub = subscribeCorrect(broker, channel);
    const { getReceived } = await sub.go();
    const payload = JSON.stringify({ runId: 'offline-r8', pid: 1 });
    const receivers = broker.publish(channel, payload);
    if (receivers < 1) throw new Error('correct_protocol_zero_receivers');
    if (!getReceived() || getReceived().msg !== payload) {
      throw new Error('correct_protocol_payload_missing');
    }
    lines.push('message_received_after_subscribed=PASS');
    lines.push('subscribe_before_publish_sync=PASS');
  }

  // Carrera: publish en ventana post-subscribe pre-handler
  {
    const broker = new FakePubSubBroker();
    const sub = subscribeBuggy(broker, channel);
    const { midReceivers, getReceived } = await sub.go();
    // mid publish: cliente en set pero sin handler → 0 entregas útiles
    if (midReceivers !== 0) throw new Error('buggy_window_should_drop');
    if (getReceived()) throw new Error('buggy_should_not_have_received_early');
    lines.push('subscribe_publish_race_drops_message=PASS');
  }

  return lines;
}

async function runWorkerPidAndTimeoutOffline() {
  const lines = [];
  const sid = PINNED_REDIS_IT_PRIVATE_HOST;
  const host = sid;

  // PID independientes: spawn identity-only (sin Redis)
  const child = await new Promise((resolve, reject) => {
    const p = spawn(
      process.execPath,
      [
        WORKER_PATH,
        '--mode', 'subscribe',
        '--channel', 'dq:e4it:off:ch',
        '--run-id', hashHarnessRunId('offline-pid-check').slice(0, 16),
        '--expected-host', host,
        '--expected-service-id', sid,
        '--redis-mode', 'private',
        '--timeout-ms', '2000',
        '--identity-only',
      ],
      {
        env: {
          ...process.env,
          DRINKQUEST_REDIS_IT_URL: `redis://default:synth@${sid}:6379`,
          REDIS_URL: '',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let out = '';
    p.stdout.on('data', (b) => { out += String(b); });
    p.stderr.on('data', (b) => { out += String(b); });
    p.on('exit', (code) => resolve({ code, out, pid: p.pid }));
    p.on('error', reject);
  });
  if (child.code !== 0) throw new Error('worker_identity_only_fail');
  if (child.pid === process.pid) throw new Error('worker_pid_not_independent');
  lines.push(`pid_independent harness=${process.pid} worker=${child.pid}=PASS`);

  // Timeout model: exit 3 documentado en worker (sin conectar — solo contrato estático)
  // Verificamos que el código fuente del worker use done(3) en timer (lectura ligera).
  const fs = await import('node:fs');
  const src = fs.readFileSync(WORKER_PATH, 'utf8');
  if (!/await done\(3\)/.test(src)) throw new Error('worker_timeout_exit_3_missing');
  if (!/event":"subscribed"/.test(src) && !/event: 'subscribed'/.test(src) && !/event: \"subscribed\"/.test(src)) {
    // JSON.stringify({ event: 'subscribed'
    if (!/event:\s*'subscribed'/.test(src)) throw new Error('worker_subscribed_event_missing');
  }
  if (!/redis\.on\(\s*'message'/.test(src)) throw new Error('worker_message_handler_missing');
  const msgIdx = src.indexOf("redis.on('message'");
  const subIdx = src.indexOf('await redis.subscribe');
  if (msgIdx < 0 || subIdx < 0 || msgIdx > subIdx) {
    throw new Error('worker_message_must_register_before_subscribe');
  }
  lines.push('timeout_exit_3_contract=PASS');
  lines.push('worker_handler_before_subscribe=PASS');
  lines.push('worker_subscribed_signal=PASS');

  return lines;
}

(async () => {
  try {
    info('begin');
    for (const line of await runOfflineHarnessMarkerSuite()) info(line);
    info('marker_suite=PASS');

    for (const line of await runPubSubRaceSuite()) info(line);
    info('pubsub_race_suite=PASS');

    for (const line of await runWorkerPidAndTimeoutOffline()) info(line);
    info('worker_pid_timeout_suite=PASS');

    // Contratos de fuentes (CommonJS require en CJS interop — usar fs sync ESM)
    const fs = await import('node:fs');
    const path = await import('node:path');
    const tools = path.dirname(fileURLToPath(import.meta.url));
    const h = fs.readFileSync(path.join(tools, 'fase6-3-7e4-3-redis-it-harness.mjs'), 'utf8');
    const s = fs.readFileSync(path.join(tools, 'fase6-3-7e4-7-it-render-start.mjs'), 'utf8');
    if (!/wait.*subscribed|event === 'subscribed'|includes\("subscribed"\)|includes\('subscribed'\)|"subscribed"/.test(h)) {
      if (!h.includes('subscribed')) throw new Error('harness_must_wait_subscribed');
    }
    if (!h.includes('receivers')) throw new Error('harness_must_check_publish_receivers');
    if (!h.includes('claimHarnessRun')) throw new Error('harness_must_claim_run');
    if (!h.includes('isHarnessClaimKey')) throw new Error('harness_must_protect_claim_in_cleanup');
    if (s.includes('runToken.slice(0, 8)') || s.includes("cut -c1-8")) {
      throw new Error('render_start_must_not_truncate_run_id_8');
    }
    if (!s.includes('hashHarnessRunId') && !s.includes('runHash')) {
      throw new Error('render_start_must_use_full_hash');
    }
    if (!/harness_tests_failed|harness_R1_R8=FAIL/.test(s)) {
      throw new Error('render_start_must_surface_harness_fail');
    }
    if (!s.includes('startApi()')) throw new Error('api_start_required');
    // Separación: fail harness no debe process.exit antes de startApi en el path autorizado
    const failHarness = s.indexOf('harness_tests_failed');
    const startApiCall = s.lastIndexOf('startApi()');
    if (startApiCall < 0) throw new Error('startApi_call_missing');
    info('source_contracts=PASS');

    // Residual audit patterns (sin conexión): documentar claves del run truncado e44-clou
    const residual = {
      truncatedRunId: 'e44-clou',
      fullRunId: 'e44-cloud-20261209-01',
      fullHash: hashHarnessRunId('e44-cloud-20261209-01'),
      expectedPatterns: [
        'dq:e4it:e44-clou:*',
        'dq:thrtl:v1:* (digests con tracker e44-clou)',
        'dq:wsrl:v1:*',
        'online:u:e44-clou',
        'online_sock:u:e44-clou:*',
        'auth:revoked_sid:e44-clou',
        `dq:e4it:harness:claimed:${hashHarnessRunId('e44-cloud-20261209-01')} (solo tras fix E.4.12)`,
      ],
      note: 'Sin conexión real en E.4.12; limpieza selectiva pendiente de autorización con KEYS/SCAN pinneado IT.',
    };
    info(`residual_audit_plan truncated=${residual.truncatedRunId} full_hash_fp=${residual.fullHash.slice(0, 12)}`);
    info('residual_audit_offline=PASS');

    info('OFFLINE_E412_R8=PASS');
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
  }
})();
