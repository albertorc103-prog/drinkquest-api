/**
 * E.9.16 — Cliente HTTP fail-closed.
 * HTTP 200 no es evidencia suficiente. Reintentos 429 limitados.
 */

export const E916_MAX_429_RETRIES = 3;

export function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function parseRetryAfterMs(headers, fallbackMs = 250) {
  const raw = headers?.get?.('retry-after') ?? headers?.['retry-after'] ?? null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 5_000);
  return fallbackMs;
}

export function isHttp200Only(observation) {
  return Number(observation?.status) === 200 && observation?.body == null;
}

/**
 * @param {object} opts
 * @param {typeof fetch} [opts.fetchImpl]
 * @param {(ms:number)=>Promise<void>} [opts.sleep]
 */
export async function requestJson(opts) {
  const {
    url,
    method = 'GET',
    token,
    body,
    fetchImpl = fetch,
    sleep = sleepMs,
    max429Retries = E916_MAX_429_RETRIES,
    timeoutMs = 20_000,
  } = opts;

  let attempt = 0;
  let last = null;
  while (attempt <= max429Retries) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers = { accept: 'application/json' };
      if (token) headers.authorization = `Bearer ${token}`;
      if (body !== undefined) headers['content-type'] = 'application/json';
      const res = await fetchImpl(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      const text = await res.text();
      let parsed = null;
      if (text) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = { raw: text.slice(0, 240) };
        }
      }
      last = {
        status: res.status,
        ok: res.ok,
        body: parsed,
        headers: res.headers,
        attempts: attempt + 1,
      };
      if (res.status !== 429) return last;
      if (attempt === max429Retries) {
        return { ...last, exhausted429: true };
      }
      await sleep(parseRetryAfterMs(res.headers));
      attempt += 1;
    } finally {
      clearTimeout(timer);
    }
  }
  return last;
}

export function requireBodyEvidence(observation, label) {
  if (!observation || typeof observation.status !== 'number') {
    return { ok: false, reason: `${label}:missing_observation` };
  }
  if (observation.exhausted429) {
    return { ok: false, reason: `${label}:http_429_exhausted` };
  }
  if (isHttp200Only(observation)) {
    return { ok: false, reason: `${label}:http_200_without_body` };
  }
  return { ok: true };
}
