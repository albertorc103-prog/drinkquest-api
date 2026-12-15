const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const E8_FIXTURE_EMAIL_RE =
  /^e8\.[a-z0-9-]+\.[a-z0-9-]+@it\.drinkquest\.invalid$/;
export const E8_FIXTURE_DISPLAY_PREFIX = 'E8 ';
export const E8_PRIVACY_MAX_FIXTURES = 4;
export const E8_PRIVACY_MESSAGE_ID_RE = /^E8-P[1-6]-[a-z0-9]{6,16}$/i;

export function isE8FixtureEmail(email: string): boolean {
  return E8_FIXTURE_EMAIL_RE.test(String(email || '').trim().toLowerCase());
}

export function isE8FixtureIdentity(user: {
  email?: string | null;
  displayName?: string | null;
  role?: string | null;
}): boolean {
  return (
    isE8FixtureEmail(String(user.email || '')) &&
    String(user.displayName || '').startsWith(E8_FIXTURE_DISPLAY_PREFIX) &&
    String(user.role || '') === 'USER'
  );
}

export function isE8Uuid(value: string): boolean {
  return UUID_RE.test(String(value || '').trim());
}

/**
 * Allowlist exacta de userId de la ejecución (no basta el prefijo e8).
 * Fuente: DRINKQUEST_IT_E8_PRIVACY_FIXTURE_USER_IDS=uuid,uuid
 */
export function parseAuthorizedFixtureUserIds(
  env: NodeJS.ProcessEnv = process.env,
): Set<string> {
  const raw = String(env.DRINKQUEST_IT_E8_PRIVACY_FIXTURE_USER_IDS || '').trim();
  if (!raw) throw new Error('e8_privacy_fixture_allowlist_absent');
  const ids = [
    ...new Set(
      raw
        .split(',')
        .map((part) => part.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
  if (ids.length === 0) throw new Error('e8_privacy_fixture_allowlist_absent');
  if (ids.length > E8_PRIVACY_MAX_FIXTURES) throw new Error('e8_privacy_fixture_allowlist_limit');
  if (ids.some((id) => !isE8Uuid(id))) throw new Error('e8_privacy_fixture_allowlist_invalid');
  return new Set(ids);
}

export function assertAuthorizedFixtureUserId(
  userId: string,
  allowlist: Set<string>,
): string {
  const id = String(userId || '').trim().toLowerCase();
  if (!isE8Uuid(id)) throw new Error('fixture_user_id_invalid');
  if (!allowlist.has(id)) throw new Error('fixture_user_id_not_allowlisted');
  return id;
}

export function assertE8PrivacyProcessGate(env: NodeJS.ProcessEnv = process.env): void {
  if (String(env.DRINKQUEST_IT_ENV || '') !== '1') throw new Error('e8_privacy_not_it');
  const token = String(env.DRINKQUEST_IT_E8_PRIVACY_PROCESS_TOKEN || '');
  if (!token) throw new Error('e8_privacy_token_absent');
  if (token.length < 32) throw new Error('e8_privacy_token_weak');
  parseAuthorizedFixtureUserIds(env);
}

export function assertE8PrivacyMessageId(messageId: string): string {
  const value = String(messageId || '').trim();
  if (!E8_PRIVACY_MESSAGE_ID_RE.test(value)) throw new Error('e8_privacy_message_id_invalid');
  return value;
}
