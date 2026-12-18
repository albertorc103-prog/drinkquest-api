/**
 * E.9.16 — Autenticación estándar para trial eligibility y excepción admin.
 * No relaja guards. Credenciales ausentes => BLOCKED, nunca PASS.
 */

export function resolveCommercialAuthReadiness(env = process.env) {
  const missing = [];
  if (!String(env.DRINKQUEST_IT_E9_BAR_EMAIL || '').trim()) missing.push('DRINKQUEST_IT_E9_BAR_EMAIL');
  if (!String(env.DRINKQUEST_IT_E9_BAR_PASSWORD || '').trim()) missing.push('DRINKQUEST_IT_E9_BAR_PASSWORD');
  if (!String(env.DRINKQUEST_IT_E9_ADMIN_EMAIL || '').trim()) missing.push('DRINKQUEST_IT_E9_ADMIN_EMAIL');
  if (!String(env.DRINKQUEST_IT_E9_ADMIN_PASSWORD || '').trim()) {
    missing.push('DRINKQUEST_IT_E9_ADMIN_PASSWORD');
  }
  if (!String(env.DRINKQUEST_IT_E9_USER_EMAIL || '').trim()) missing.push('DRINKQUEST_IT_E9_USER_EMAIL');
  if (!String(env.DRINKQUEST_IT_E9_USER_PASSWORD || '').trim()) {
    missing.push('DRINKQUEST_IT_E9_USER_PASSWORD');
  }
  if (missing.length) {
    return { ready: false, status: 'BLOCKED', reason: 'CREDENTIALS_MISSING', missing };
  }
  return { ready: true, status: 'READY', missing: [] };
}

export function sessionFromLoginBody(body) {
  const accessToken = body?.accessToken || body?.access_token || body?.tokens?.accessToken;
  const role = body?.user?.role || body?.role || null;
  if (!accessToken || typeof accessToken !== 'string') {
    return { ok: false, reason: 'login_missing_access_token' };
  }
  return { ok: true, accessToken, role };
}

export function assertAdminSession(session) {
  if (!session?.ok) return { ok: false, reason: session?.reason || 'admin_session_missing' };
  if (session.role !== 'ADMIN' && session.role !== 'SUPER_ADMIN') {
    return { ok: false, reason: 'admin_role_required' };
  }
  return { ok: true };
}

export async function loginStandard({
  baseUrl,
  email,
  password,
  intent,
  requestJson,
}) {
  if (!email || !password) {
    return { ok: false, status: 'BLOCKED', reason: 'CREDENTIALS_MISSING' };
  }
  const observation = await requestJson({
    url: `${String(baseUrl).replace(/\/$/, '')}/api/v1/auth/login`,
    method: 'POST',
    body: intent ? { email, password, intent } : { email, password },
  });
  if (observation.status !== 200 && observation.status !== 201) {
    return { ok: false, status: 'FAIL', reason: `login_http_${observation.status}`, observation };
  }
  const session = sessionFromLoginBody(observation.body);
  if (!session.ok) return { ...session, status: 'FAIL', observation };
  return { ok: true, status: 'AUTHENTICATED', ...session, observation };
}

export async function verifyEmailWithAuthorizedOtp({
  baseUrl,
  code,
  accessToken,
  requestJson,
}) {
  if (!/^\d{6}$/.test(String(code || ''))) {
    return { ok: false, status: 'BLOCKED', reason: 'OTP_CODE_MISSING' };
  }
  const observation = await requestJson({
    url: `${String(baseUrl).replace(/\/$/, '')}/api/v1/auth/verify-email`,
    method: 'POST',
    token: accessToken,
    body: { token: String(code) },
  });
  if (observation.status !== 200 && observation.status !== 201) {
    return { ok: false, status: 'FAIL', reason: `verify_email_http_${observation.status}`, observation };
  }
  if (observation.body == null) {
    return { ok: false, status: 'FAIL', reason: 'verify_email_http_200_without_body', observation };
  }
  return { ok: true, status: 'EMAIL_VERIFIED', observation };
}

export const E916_TRIAL_ADMIN_CASES = Object.freeze([
  {
    id: 'trial-eligibility-first-register',
    method: 'POST',
    path: '/auth/register',
    evidence: 'nuevo BAR recibe trial solo si elegibilidad lo permite; access.commercialState',
  },
  {
    id: 'trial-eligibility-reuse-denied',
    method: 'POST',
    path: '/bars/subscription/checkout',
    evidence: 'segundo trial denegado sin excepción admin vigente',
  },
  {
    id: 'admin-trial-exception',
    method: 'POST',
    path: '/admin/bars/:id/trial/exception',
    evidence: 'JWT admin estándar; excepción de un solo uso; no reinicia trial activo',
  },
  {
    id: 'admin-enable-promotions-explorer-denied',
    method: 'PATCH',
    path: '/admin/bars/:id/promotions/enable',
    evidence: 'Explorer sigue sin promociones aunque el admin lo intente',
  },
]);
