import { registerAs } from '@nestjs/config';

const DEV_ACCESS_FALLBACK = 'dev_access_secret_change_in_production';
const DEV_REFRESH_FALLBACK = 'dev_refresh_secret_change_in_production';

const INSECURE_SECRET_VALUES = new Set([
  DEV_ACCESS_FALLBACK,
  DEV_REFRESH_FALLBACK,
  'changeme',
  'secret',
  'password',
  'jwt_secret',
]);

const MIN_PRODUCTION_SECRET_LENGTH = 32;

export type AuthSecretsResolution = {
  accessSecret: string;
  refreshSecret: string;
  accessExpires: string;
  refreshExpires: string;
};

/**
 * Resuelve y valida secretos JWT.
 * En production: fail-closed si faltan, son cortos, inseguros o access===refresh.
 * No registra ni imprime el valor de los secretos.
 */
export function resolveAuthSecrets(env: NodeJS.ProcessEnv = process.env): AuthSecretsResolution {
  const nodeEnv = (env.NODE_ENV ?? 'development').trim();
  const isProduction = nodeEnv === 'production';
  const shared = env.JWT_SECRET?.trim() || '';
  const accessRaw = env.JWT_ACCESS_SECRET?.trim() || shared;
  const refreshRaw = env.JWT_REFRESH_SECRET?.trim() || shared;

  if (isProduction) {
    assertProductionSecret('JWT_ACCESS_SECRET', accessRaw);
    assertProductionSecret('JWT_REFRESH_SECRET', refreshRaw);
    if (accessRaw === refreshRaw) {
      throw new Error(
        'JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must be distinct values in production.',
      );
    }
    return {
      accessSecret: accessRaw,
      refreshSecret: refreshRaw,
      accessExpires: env.JWT_ACCESS_EXPIRES?.trim() || '15m',
      refreshExpires: env.JWT_REFRESH_EXPIRES?.trim() || '7d',
    };
  }

  return {
    accessSecret: accessRaw || DEV_ACCESS_FALLBACK,
    refreshSecret: refreshRaw || DEV_REFRESH_FALLBACK,
    accessExpires: env.JWT_ACCESS_EXPIRES?.trim() || '15m',
    refreshExpires: env.JWT_REFRESH_EXPIRES?.trim() || '7d',
  };
}

function assertProductionSecret(name: string, value: string): void {
  if (!value) {
    throw new Error(
      `${name} (or JWT_SECRET) is required in production. Set a strong secret (>= ${MIN_PRODUCTION_SECRET_LENGTH} chars) on Render.`,
    );
  }
  if (value.length < MIN_PRODUCTION_SECRET_LENGTH) {
    throw new Error(
      `${name} must be at least ${MIN_PRODUCTION_SECRET_LENGTH} characters in production.`,
    );
  }
  if (INSECURE_SECRET_VALUES.has(value.toLowerCase()) || INSECURE_SECRET_VALUES.has(value)) {
    throw new Error(
      `${name} uses an insecure development fallback and is not allowed in production.`,
    );
  }
}

export default registerAs('auth', () => resolveAuthSecrets(process.env));
