/**
 * Impide que suites de integración destructivas usen DATABASE_URL de producción.
 *
 * Uso:
 *   node tools/guard-integration-database.mjs
 *   ACCOUNT_DELETION_IT=1 node tools/guard-integration-database.mjs && ...
 *
 * Override de emergencia (no usar en prod):
 *   ALLOW_DESTRUCTIVE_DATABASE=1
 */
function safeHostFromDatabaseUrl(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const normalized = raw.replace(/^postgresql:/i, 'http:').replace(/^postgres:/i, 'http:');
    return new URL(normalized).hostname.toLowerCase();
  } catch {
    return null;
  }
}

const url = process.env.DATABASE_URL;
const host = safeHostFromDatabaseUrl(url);

if (process.env.ALLOW_DESTRUCTIVE_DATABASE === '1') {
  console.warn(
    '[guard-integration-database] ALLOW_DESTRUCTIVE_DATABASE=1 — skip host guard (dangerous).',
  );
  process.exit(0);
}

if (!host) {
  console.error('[guard-integration-database] DATABASE_URL ausente o inválida. Abortando.');
  process.exit(1);
}

const blockedPatterns = [
  /\.render\.com$/i,
  /\.onrender\.com$/i,
  /^dpg-/i,
];

/** Hostnames/fragmentos típicos de drinkquest-db de producción. */
const blockedExact = new Set(
  (process.env.PRODUCTION_DATABASE_HOSTS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
);

const looksProdName =
  /drinkquest.*prod/i.test(host) ||
  /prod.*drinkquest/i.test(host) ||
  host.includes('drinkquest-db');

const blocked =
  blockedPatterns.some((re) => re.test(host)) ||
  blockedExact.has(host) ||
  looksProdName ||
  process.env.NODE_ENV === 'production';

if (blocked) {
  console.error('[guard-integration-database] BLOQUEADO: parece DATABASE_URL de producción.');
  console.error(`[guard-integration-database] host=${host}`);
  console.error(
    '[guard-integration-database] Usa una instancia PostgreSQL 14+ aislada (cloud/CI) distinta de prod.',
  );
  process.exit(1);
}

if (process.env.ACCOUNT_DELETION_IT !== '1' && process.env.COMMERCIAL_LEADS_IT !== '1') {
  console.error(
    '[guard-integration-database] Requiere ACCOUNT_DELETION_IT=1 y/o COMMERCIAL_LEADS_IT=1.',
  );
  process.exit(1);
}

console.log(`[guard-integration-database] OK host=${host}`);
process.exit(0);
