/**
 * E.9.16 — Verificación de correo por OTP real.
 * No hay bypass. Si no existe buzón de pruebas autorizado, el caso queda BLOCKED.
 */

const OTP_RE = /\b(\d{6})\b/;

export function resolveOtpMailboxConfig(env = process.env) {
  const url = String(env.DRINKQUEST_IT_E9_OTP_MAILBOX_URL || '').trim();
  const token = String(env.DRINKQUEST_IT_E9_OTP_MAILBOX_TOKEN || '').trim();
  if (!url || !token) {
    return {
      ready: false,
      status: 'BLOCKED',
      reason: 'OTP_MAILBOX_NOT_CONFIGURED',
    };
  }
  return { ready: true, status: 'READY', url, token };
}

export function extractOtpFromMessage(message, recipient) {
  const to = String(message?.to || message?.recipient || '').trim().toLowerCase();
  const expected = String(recipient || '').trim().toLowerCase();
  if (!expected || to !== expected) return null;
  const text = `${message?.subject || ''}\n${message?.text || ''}\n${message?.body || ''}`;
  const match = text.match(OTP_RE);
  return match ? match[1] : null;
}

/**
 * Lee el OTP del buzón autorizado. Nunca inventa ni reutiliza un código fijo.
 */
export async function fetchAuthorizedOtp({
  env = process.env,
  recipient,
  fetchImpl = fetch,
  sinceIso,
} = {}) {
  const cfg = resolveOtpMailboxConfig(env);
  if (!cfg.ready) return cfg;
  if (!recipient) {
    return { ready: false, status: 'BLOCKED', reason: 'OTP_RECIPIENT_MISSING' };
  }

  const url = new URL(cfg.url);
  url.searchParams.set('to', recipient);
  if (sinceIso) url.searchParams.set('since', sinceIso);

  const res = await fetchImpl(url, {
    headers: { authorization: `Bearer ${cfg.token}`, accept: 'application/json' },
  });
  if (res.status === 401 || res.status === 403) {
    return { ready: false, status: 'BLOCKED', reason: 'OTP_MAILBOX_UNAUTHORIZED' };
  }
  if (!res.ok) {
    return { ready: false, status: 'BLOCKED', reason: `OTP_MAILBOX_HTTP_${res.status}` };
  }
  const payload = await res.json();
  const messages = Array.isArray(payload) ? payload : payload?.messages || [];
  for (const message of messages) {
    const code = extractOtpFromMessage(message, recipient);
    if (code) {
      return { ready: true, status: 'OTP_FOUND', code, recipient };
    }
  }
  return { ready: false, status: 'BLOCKED', reason: 'OTP_NOT_FOUND_IN_MAILBOX' };
}

export function assertNoOtpBypass(sourceText) {
  const banned = [
    'DEV_OTP',
    'otpBypass',
    'skipEmailVerification',
    "emailVerified: true",
    'OTP_BYPASS',
  ];
  return banned.filter((token) => sourceText.includes(token));
}
