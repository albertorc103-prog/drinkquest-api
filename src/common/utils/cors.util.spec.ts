import {
  DEFAULT_WEB_PROD_ORIGINS,
  buildCorsOptions,
  mergeCorsOrigins,
  parseCorsOrigins,
} from './cors.util';

describe('cors.util (Fase 6.1)', () => {
  it('parsea CORS_ORIGINS por comas y trim', () => {
    expect(parseCorsOrigins(' https://drinkquest.app , https://www.drinkquest.app ')).toEqual([
      'https://drinkquest.app',
      'https://www.drinkquest.app',
    ]);
  });

  it('incluye orígenes web oficiales en el merge', () => {
    const merged = mergeCorsOrigins('');
    for (const o of DEFAULT_WEB_PROD_ORIGINS) {
      expect(merged).toContain(o);
    }
    expect(merged).toContain('https://api.drinkquest.app');
  });

  it('producción rechaza wildcard vacío sin appPublicUrl', () => {
    expect(() => buildCorsOptions('production', '', '')).toThrow(/CORS_ORIGINS/);
  });

  it('producción permite drinkquest.app vía merge + CORS_ORIGINS', () => {
    const opts = buildCorsOptions(
      'production',
      'https://drinkquest.app,https://www.drinkquest.app',
      'https://api.drinkquest.app',
    );
    expect(opts.credentials).toBe(true);
    expect(opts.methods).toContain('OPTIONS');
    expect(opts.allowedHeaders).toEqual(
      expect.arrayContaining(['Authorization', 'Content-Type', 'Idempotency-Key']),
    );

    const originFn = opts.origin as (origin: string, cb: (err: Error | null, ok?: boolean) => void) => void;
    originFn('https://drinkquest.app', (err, ok) => {
      expect(err).toBeNull();
      expect(ok).toBe(true);
    });
    originFn('https://evil.example', (err) => {
      expect(err).toBeInstanceOf(Error);
    });
    originFn(undefined as unknown as string, (err, ok) => {
      expect(err).toBeNull();
      expect(ok).toBe(true);
    });
  });
});
