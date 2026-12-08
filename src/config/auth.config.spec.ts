import { resolveAuthSecrets } from './auth.config';

describe('auth.config resolveAuthSecrets (SEC-7A-10)', () => {
  const strongA = 'prod_access_secret_value_32chars_min!!';
  const strongB = 'prod_refresh_secret_value_32chars_min!';

  it('desarrollo permite fallbacks inseguros si faltan env', () => {
    const secrets = resolveAuthSecrets({ NODE_ENV: 'development' });
    expect(secrets.accessSecret).toContain('dev_access');
    expect(secrets.refreshSecret).toContain('dev_refresh');
  });

  it('producción con secretos válidos y distintos PASS', () => {
    const secrets = resolveAuthSecrets({
      NODE_ENV: 'production',
      JWT_ACCESS_SECRET: strongA,
      JWT_REFRESH_SECRET: strongB,
    });
    expect(secrets.accessSecret).toBe(strongA);
    expect(secrets.refreshSecret).toBe(strongB);
  });

  it('producción fail-closed si faltan secretos', () => {
    expect(() => resolveAuthSecrets({ NODE_ENV: 'production' })).toThrow(/JWT_ACCESS_SECRET/);
  });

  it('producción rechaza secretos cortos o fallbacks de desarrollo', () => {
    expect(() =>
      resolveAuthSecrets({
        NODE_ENV: 'production',
        JWT_ACCESS_SECRET: 'short',
        JWT_REFRESH_SECRET: strongB,
      }),
    ).toThrow(/at least 32/);

    expect(() =>
      resolveAuthSecrets({
        NODE_ENV: 'production',
        JWT_ACCESS_SECRET: 'dev_access_secret_change_in_production',
        JWT_REFRESH_SECRET: strongB,
      }),
    ).toThrow(/insecure/);
  });

  it('producción exige access !== refresh', () => {
    expect(() =>
      resolveAuthSecrets({
        NODE_ENV: 'production',
        JWT_ACCESS_SECRET: strongA,
        JWT_REFRESH_SECRET: strongA,
      }),
    ).toThrow(/distinct/);
  });

  it('producción acepta JWT_SECRET compartido solo si access/refresh env los diferencian', () => {
    expect(() =>
      resolveAuthSecrets({
        NODE_ENV: 'production',
        JWT_SECRET: strongA,
      }),
    ).toThrow(/distinct/);

    const secrets = resolveAuthSecrets({
      NODE_ENV: 'production',
      JWT_SECRET: strongA,
      JWT_REFRESH_SECRET: strongB,
    });
    expect(secrets.accessSecret).toBe(strongA);
    expect(secrets.refreshSecret).toBe(strongB);
  });
});
