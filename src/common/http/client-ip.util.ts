import { createHash } from 'node:crypto';
import type { Request } from 'express';

export const MAX_TRUST_PROXY_HOPS = 5;

export type TrustProxyResolution = {
  /** Saltos Express `trust proxy` (entero ≥ 0). Nunca `true`. */
  hops: number;
  /** Origen de la decisión (para logs de arranque sin secretos). */
  source: 'explicit_hops' | 'development_default' | 'test_default';
};

/**
 * Resuelve hops de proxy confiables.
 *
 * - Rechaza `TRUST_PROXY=true` / confianza ilimitada (SEC-7A-04).
 * - Production: exige `TRUST_PROXY_HOPS` entero 0..MAX (fail-closed; sin valor productivo arbitrario).
 * - Development/test: default 0 (socket directo) si no hay override.
 *
 * Despliegue bloqueado operativamente hasta validar topología Render/Cloudflare
 * y fijar TRUST_PROXY_HOPS en el panel (no se asume 1 ni 2 en código).
 */
export function resolveTrustProxyHops(
  env: NodeJS.ProcessEnv = process.env,
): TrustProxyResolution {
  const nodeEnv = (env.NODE_ENV ?? 'development').trim();
  const isProd = nodeEnv === 'production';
  const rawHops = env.TRUST_PROXY_HOPS?.trim();
  const rawLegacy = env.TRUST_PROXY?.trim().toLowerCase();

  if (rawLegacy === 'true' || rawLegacy === 'yes' || rawLegacy === '*') {
    throw new Error(
      'TRUST_PROXY=true (confianza ilimitada) no está permitido. ' +
        'Define TRUST_PROXY_HOPS como entero 0..5 tras validar la topología (fase 6.3.7E/F). ' +
        'Despliegue bloqueado hasta esa verificación.',
    );
  }

  if (rawHops != null && rawHops !== '') {
    if (!/^\d+$/.test(rawHops)) {
      throw new Error('TRUST_PROXY_HOPS must be a non-negative integer (0..5).');
    }
    const hops = Number.parseInt(rawHops, 10);
    if (hops < 0 || hops > MAX_TRUST_PROXY_HOPS) {
      throw new Error(
        `TRUST_PROXY_HOPS out of range (0..${MAX_TRUST_PROXY_HOPS}). Received: ${hops}`,
      );
    }
    return { hops, source: 'explicit_hops' };
  }

  if (rawLegacy === 'false' || rawLegacy === '0' || rawLegacy === 'no') {
    return { hops: 0, source: isProd ? 'explicit_hops' : 'development_default' };
  }

  if (isProd) {
    throw new Error(
      'TRUST_PROXY_HOPS is required in production (integer 0..5). ' +
        'Deploy blocked until Render/Cloudflare hop count is verified and set. ' +
        'Do not use TRUST_PROXY=true. Candidates to validate in 6.3.7E/F only: 1 or 2 (unconfirmed).',
    );
  }

  return {
    hops: 0,
    source: nodeEnv === 'test' ? 'test_default' : 'development_default',
  };
}

/** Valor seguro para `expressApp.set('trust proxy', …)` — solo número. */
export function expressTrustProxySetting(hops: number): number {
  if (!Number.isInteger(hops) || hops < 0 || hops > MAX_TRUST_PROXY_HOPS) {
    throw new Error(`Invalid trust proxy hops: ${hops}`);
  }
  return hops;
}

/**
 * Parsea XFF de forma tolerante; entradas vacías/basura se descartan después
 * con `looksLikeIp`. No se usan X-Real-IP ni Forwarded (fuera de política).
 */
export function parseForwardedForHeader(
  value: string | string[] | undefined,
): string[] {
  if (value == null) return [];
  const raw = Array.isArray(value) ? value.join(',') : String(value);
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s.length <= 128);
}

export function looksLikeIp(value: string): boolean {
  if (!value || value === 'unknown') return false;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) return true;
  // IPv6 (incl. comprimido): debe contener ':' y solo hex/colon.
  if (value.includes(':') && /^[0-9a-f:]+$/i.test(value)) return true;
  return false;
}

/**
 * Normaliza IPv4/IPv6 para tracking (zona, IPv4-mapped, lowercase, longitud).
 */
export function normalizeIpAddress(raw?: string | null): string {
  if (raw == null) return 'unknown';
  let s = String(raw).trim().toLowerCase();
  if (!s || s === 'unknown') return 'unknown';
  if (s.startsWith('[') && s.includes(']')) {
    s = s.slice(1, s.indexOf(']'));
  } else if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(s)) {
    s = s.slice(0, s.lastIndexOf(':'));
  }
  s = (s.split('%')[0] ?? s).trim();
  if (s.startsWith('::ffff:')) s = s.slice('::ffff:'.length);
  if (!s || !looksLikeIp(s)) return 'unknown';
  return s.slice(0, 128);
}

/**
 * Misma normalización de email que Auth (trim + lower) para claves de throttle.
 * Nunca se registra el email en claro.
 */
export function normalizeAuthEmail(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase();
}

export function accountEmailTrackerKey(emailNormalized: string): string {
  const acct = createHash('sha256').update(emailNormalized, 'utf8').digest('hex').slice(0, 24);
  return `acct:${acct}`;
}

/**
 * Resuelve IP de cliente con hops explícitos (misma idea que proxy-addr hops).
 * Cadena = [...X-Forwarded-For, socketRemote]. Cliente ≈ índice length-1-hops.
 * hops=0 → solo socket (ignora XFF / X-Real-IP / Forwarded).
 */
export function resolveClientIpFromParts(
  socketRemote: string | undefined,
  forwardedFor: string | string[] | undefined,
  hops: number,
): string {
  const remote = normalizeIpAddress(socketRemote);
  const safeHops = Number.isInteger(hops) && hops > 0 ? Math.min(hops, MAX_TRUST_PROXY_HOPS) : 0;
  if (safeHops === 0) return remote || 'unknown';

  const forwarded = parseForwardedForHeader(forwardedFor)
    .map(normalizeIpAddress)
    .filter(looksLikeIp);
  const chain = [...forwarded, remote].filter((ip) => ip && ip !== 'unknown');
  if (chain.length === 0) return 'unknown';
  const idx = Math.max(0, chain.length - 1 - safeHops);
  return chain[idx] ?? remote ?? 'unknown';
}

/**
 * IP de cliente a partir de Request Express tras `trust proxy` numérico.
 * Solo X-Forwarded-For entra en la cadena hop (vía Express/`proxy-addr`);
 * X-Real-IP y Forwarded se ignoran deliberadamente.
 */
export function resolveClientIp(
  req: Pick<Request, 'ip' | 'ips' | 'socket' | 'headers'> & {
    connection?: { remoteAddress?: string };
  },
  hops: number,
): string {
  const socketRemote =
    req.socket?.remoteAddress ??
    req.connection?.remoteAddress ??
    undefined;

  if (hops > 0 && typeof req.ip === 'string' && req.ip.trim()) {
    return normalizeIpAddress(req.ip);
  }

  return resolveClientIpFromParts(
    socketRemote,
    req.headers?.['x-forwarded-for'] as string | string[] | undefined,
    hops,
  );
}

export type ThrottleTrackerParts = {
  /** Siempre presente: límite por IP confiable. */
  ipTracker: string;
  /**
   * Límite independiente por cuenta/sesión cuando aplica:
   * - `user:<jwt.sub>` si hay JWT access validado
   * - `acct:<hash>` si hay email en body (login/register/forgot)
   */
  accountTracker: string | null;
};

/**
 * Trackers independientes (SEC-7A-04 C.1.1):
 * - Cambiar email NO evade el límite por IP.
 * - Cambiar IP NO evade el límite por cuenta/sesión.
 * - userId solo desde JWT validado (no body).
 */
export function resolveThrottleTrackerParts(
  req: {
    ip?: string;
    ips?: string[];
    socket?: { remoteAddress?: string };
    headers?: Record<string, unknown>;
    body?: unknown;
    user?: { sub?: string };
  },
  hops: number,
  opts?: { validatedUserId?: string | null },
): ThrottleTrackerParts {
  const ip = resolveClientIp(req as Request, hops);
  const ipTracker = `ip:${ip}`;

  const fromJwt =
    typeof opts?.validatedUserId === 'string' && opts.validatedUserId.trim()
      ? opts.validatedUserId.trim()
      : typeof req.user?.sub === 'string' && req.user.sub.trim()
        ? req.user.sub.trim()
        : '';
  if (fromJwt) {
    return { ipTracker, accountTracker: `user:${fromJwt}` };
  }

  const body = req.body as { email?: unknown } | undefined;
  const email = normalizeAuthEmail(body?.email);
  if (email) {
    return { ipTracker, accountTracker: accountEmailTrackerKey(email) };
  }

  return { ipTracker, accountTracker: null };
}

/**
 * @deprecated Preferir `resolveThrottleTrackerParts` (límites independientes).
 * Conservado solo para compat de tests antiguos → ahora equivale a IP sola.
 */
export function resolveThrottleTracker(
  req: Parameters<typeof resolveThrottleTrackerParts>[0],
  hops: number,
): string {
  return resolveThrottleTrackerParts(req, hops).ipTracker;
}
