import { createHash } from 'node:crypto';

/** Marcador estable para valores omitidos (no reversible). */
export const REDACTED = '[REDACTED]';
export const REDACTED_EMAIL = '[REDACTED_EMAIL]';

const SENSITIVE_KEY_RE =
  /^(?:.*(?:password|passwd|pwd|secret|token|refresh|access[_-]?token|api[_-]?key|apikey|authorization|cookie|set-cookie|credential|private[_-]?key|client[_-]?secret|smtp[_-]?pass|database[_-]?url|redis[_-]?url|connection[_-]?string|fcm|device[_-]?token|verification[_-]?code|otp|bearer).*)$/i;

const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]+)?\b/g;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const BASIC_RE = /\bBasic\s+[A-Za-z0-9._~+/=-]+/gi;
const CONN_URL_RE =
  /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|rediss|amqp|amqps):\/\/[^\s"'<>]+/gi;
const BREVO_KEY_RE = /\bxkeysib-[A-Za-z0-9_-]+/gi;
const SMTP_KEY_RE = /\bxsmtpsib-[A-Za-z0-9_-]+/gi;
const STRIPE_KEY_RE = /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]+/g;
const PEM_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const QUERY_SECRET_RE =
  /([?&](?:token|code|access_token|refresh_token|api_key|key|password|auth)=)[^&\s#]+/gi;
const AUTH_HEADER_LINE_RE = /(authorization\s*[:=]\s*)(["']?)[^\s"'`,;]+/gi;
const COOKIE_HEADER_LINE_RE = /(cookie\s*[:=]\s*)([^\n\r]+)/gi;
const INLINE_SECRET_ASSIGN_RE =
  /\b((?:password|passwd|pwd|secret|refresh[_-]?token|access[_-]?token|api[_-]?key|token))\s*[:=]\s*([^\s,;]+)/gi;

const MAX_DEPTH = 6;
const MAX_STRING = 4_000;
const MAX_ARRAY = 50;
const MAX_KEYS = 60;
const MAX_CAUSE_DEPTH = 3;

/**
 * @deprecated No usar en logs nuevos: el hash de email NO es anonimización irreversible
 * (offline brute-force / correlación). Preferir omitir el email o usar userIdHash de sesión.
 * Se conserva solo para migraciones/tests legados.
 */
export function emailAuditHash(email: string): string {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return 'empty';
  return createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 12);
}

export function isSensitiveLogKey(key: string): boolean {
  return SENSITIVE_KEY_RE.test(key.trim());
}

/**
 * Redacta secretos / PII en texto libre (URLs, JWT, emails, cabeceras).
 * Colapsa saltos de línea (anti log-injection). Fail-safe: no lanza.
 */
export function redactSensitiveString(input: string): string {
  try {
    let s = input.length > MAX_STRING ? `${input.slice(0, MAX_STRING)}…` : input;
    // Log injection: CR/LF/Unicode line separators → espacio.
    s = s.replace(/[\r\n\u2028\u2029]+/g, ' ');
    s = s.replace(PEM_RE, REDACTED);
    s = s.replace(JWT_RE, REDACTED);
    s = s.replace(BEARER_RE, `Bearer ${REDACTED}`);
    s = s.replace(BASIC_RE, `Basic ${REDACTED}`);
    s = s.replace(BREVO_KEY_RE, REDACTED);
    s = s.replace(SMTP_KEY_RE, REDACTED);
    s = s.replace(STRIPE_KEY_RE, REDACTED);
    s = s.replace(CONN_URL_RE, (match) => redactConnectionUrl(match));
    s = s.replace(QUERY_SECRET_RE, `$1${REDACTED}`);
    s = s.replace(AUTH_HEADER_LINE_RE, `$1$2${REDACTED}`);
    s = s.replace(COOKIE_HEADER_LINE_RE, `$1${REDACTED}`);
    s = s.replace(INLINE_SECRET_ASSIGN_RE, `$1=${REDACTED}`);
    // Email: marcador opaco (sin hash correlable).
    s = s.replace(EMAIL_RE, REDACTED_EMAIL);
    return s;
  } catch {
    return '[log_sanitize_failed]';
  }
}

function redactConnectionUrl(raw: string): string {
  try {
    const cleaned = raw.replace(/\/$/, '');
    return cleaned.replace(/^([a-z0-9+.-]+:\/\/)([^/@]+)@/i, `$1${REDACTED}@`);
  } catch {
    return REDACTED;
  }
}

export type SanitizedError = {
  name?: string;
  message: string;
  code?: string | number;
  cause?: SanitizedError;
};

/**
 * Extrae diagnóstico operativo sin stack ni payloads crudos.
 * Sanitiza `message` y cadena `cause` (profundidad acotada). Nunca incluye `stack`.
 */
export function sanitizeErrorForLog(err: unknown, causeDepth = 0): SanitizedError {
  try {
    if (err == null) return { message: 'unknown' };
    if (typeof err === 'string') return { message: redactSensitiveString(err) };
    if (err instanceof Error) {
      const rawCode = (err as unknown as { code?: unknown }).code;
      const code =
        typeof rawCode === 'string' || typeof rawCode === 'number' ? rawCode : undefined;
      const out: SanitizedError = {
        name: err.name || 'Error',
        message: redactSensitiveString(err.message || 'error'),
        code,
      };
      const cause = (err as Error & { cause?: unknown }).cause;
      if (cause != null && causeDepth < MAX_CAUSE_DEPTH) {
        out.cause = sanitizeErrorForLog(cause, causeDepth + 1);
      }
      return out;
    }
    if (typeof err === 'object') {
      const o = err as Record<string, unknown>;
      const message =
        typeof o.message === 'string'
          ? redactSensitiveString(o.message)
          : redactSensitiveString(safeJsonPreview(o));
      const code =
        typeof o.code === 'string' || typeof o.code === 'number' ? o.code : undefined;
      const name = typeof o.name === 'string' ? o.name : undefined;
      const out: SanitizedError = { name, message, code };
      if (o.cause != null && causeDepth < MAX_CAUSE_DEPTH) {
        out.cause = sanitizeErrorForLog(o.cause, causeDepth + 1);
      }
      return out;
    }
    return { message: redactSensitiveString(String(err)) };
  } catch {
    return { message: '[log_sanitize_failed]' };
  }
}

function safeJsonPreview(value: unknown): string {
  try {
    return JSON.stringify(sanitizeForLog(value)) ?? 'object';
  } catch {
    return 'object';
  }
}

/**
 * Sanitiza estructuras anidadas para logging.
 * - Claves sensibles → `[REDACTED]`
 * - Strings → `redactSensitiveString`
 * - Ciclos → `[Circular]`
 * - Nunca lanza; nunca propaga `stack`
 */
export function sanitizeForLog(value: unknown, depth = 0, seen?: WeakSet<object>): unknown {
  try {
    if (value == null) return value;
    if (typeof value === 'string') return redactSensitiveString(value);
    if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
      return value;
    }
    if (typeof value === 'symbol' || typeof value === 'function') {
      return String(value);
    }
    if (depth >= MAX_DEPTH) return '[MaxDepth]';

    if (value instanceof Error) {
      return sanitizeErrorForLog(value);
    }

    if (value instanceof Date) return value.toISOString();

    const tracker = seen ?? new WeakSet<object>();
    if (typeof value === 'object') {
      if (tracker.has(value as object)) return '[Circular]';
      tracker.add(value as object);

      if (Array.isArray(value)) {
        const slice = value.slice(0, MAX_ARRAY).map((v) => sanitizeForLog(v, depth + 1, tracker));
        if (value.length > MAX_ARRAY) slice.push(`[+${value.length - MAX_ARRAY} more]`);
        return slice;
      }

      const out: Record<string, unknown> = {};
      const entries = Object.entries(value as Record<string, unknown>).slice(0, MAX_KEYS);
      for (const [key, raw] of entries) {
        if (key === 'stack') {
          out[key] = REDACTED;
          continue;
        }
        if (isSensitiveLogKey(key)) {
          out[key] = REDACTED;
          continue;
        }
        out[key] = sanitizeForLog(raw, depth + 1, tracker);
      }
      if (Object.keys(value as object).length > MAX_KEYS) {
        out._truncated = true;
      }
      return out;
    }
    return REDACTED;
  } catch {
    return '[log_sanitize_failed]';
  }
}

/** Detalles seguros para respuesta cliente: solo omite claves sensibles; no altera códigos de negocio. */
export function sanitizeClientDetails(
  details: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (!details || typeof details !== 'object') return {};
  try {
    const out: Record<string, unknown> = {};
    for (const [key, raw] of Object.entries(details).slice(0, MAX_KEYS)) {
      if (isSensitiveLogKey(key) || key === 'stack') {
        out[key] = REDACTED;
        continue;
      }
      if (typeof raw === 'string') {
        out[key] = redactSensitiveString(raw);
      } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        out[key] = sanitizeClientDetails(raw as Record<string, unknown>);
      } else {
        out[key] = sanitizeForLog(raw);
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** Serializa de forma segura un payload de log (JSON). */
export function safeLogJson(payload: unknown): string {
  try {
    return JSON.stringify(sanitizeForLog(payload));
  } catch {
    return JSON.stringify({ event: 'log_serialize_failed' });
  }
}

/**
 * Instala wrappers de console.* para rutas anteriores al Winston Nest
 * (bootstrap / errores de arranque). Idempotente.
 */
export function installConsoleLogSanitizer(): void {
  const g = globalThis as typeof globalThis & { __dqConsoleSanitized?: boolean };
  if (g.__dqConsoleSanitized) return;
  g.__dqConsoleSanitized = true;
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      try {
        original(...args.map((a) => (typeof a === 'string' ? redactSensitiveString(a) : sanitizeForLog(a))));
      } catch {
        original('[log_sanitize_failed]');
      }
    };
  }
}
