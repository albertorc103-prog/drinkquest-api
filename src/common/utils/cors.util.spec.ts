import {
  DEFAULT_DEV_CORS_ORIGINS,
  DEFAULT_WEB_PROD_ORIGINS,
  buildCorsOptions,
  buildSocketIoCorsOptions,
  isAllowedRequestOrigin,
  mergeCorsOrigins,
  parseCorsOrigins,
} from './cors.util';

describe('cors.util (SEC-7A-10 / Fase 6.3.7C.5)', () => {
  it('parsea CORS_ORIGINS por comas y trim', () => {
    expect(parseCorsOrigins(' https://drinkquest.app , https://www.drinkquest.app ')).toEqual([
      'https://drinkquest.app',
      'https://www.drinkquest.app',
    ]);
  });

  it('merge en production NO incluye localhost / 127.0.0.1 / 10.0.2.2', () => {
    const merged = mergeCorsOrigins('', undefined, { includeDevOrigins: false });
    for (const o of DEFAULT_DEV_CORS_ORIGINS) {
      expect(merged).not.toContain(o);
    }
    for (const o of DEFAULT_WEB_PROD_ORIGINS) {
      expect(merged).toContain(o);
    }
    expect(merged).toContain('https://api.drinkquest.app');
  });

  it('merge en desarrollo SÍ incluye orígenes localhost cuando se pide', () => {
    const merged = mergeCorsOrigins('', undefined, { includeDevOrigins: true });
    expect(merged).toEqual(expect.arrayContaining([...DEFAULT_DEV_CORS_ORIGINS]));
  });

  it('producción rechaza wildcard vacío sin appPublicUrl', () => {
    expect(() => buildCorsOptions('production', '', '')).toThrow(/CORS_ORIGINS/);
  });

  it('producción permite drinkquest.app y rechaza evil sin cabeceras (callback false)', () => {
    const opts = buildCorsOptions(
      'production',
      'https://drinkquest.app,https://www.drinkquest.app',
      'https://api.drinkquest.app',
    );
    expect(opts.credentials).toBe(true);

    const originFn = opts.origin as (
      origin: string | undefined,
      cb: (err: Error | null, ok?: boolean) => void,
    ) => void;

    originFn('https://drinkquest.app', (err, ok) => {
      expect(err).toBeNull();
      expect(ok).toBe(true);
    });
    originFn('https://www.drinkquest.app', (err, ok) => {
      expect(err).toBeNull();
      expect(ok).toBe(true);
    });
    originFn('http://localhost:3000', (err, ok) => {
      expect(err).toBeNull();
      expect(ok).toBe(false);
    });
    originFn('https://evil.example', (err, ok) => {
      expect(err).toBeNull();
      expect(ok).toBe(false);
    });
    // Android / curl sin Origin
    originFn(undefined, (err, ok) => {
      expect(err).toBeNull();
      expect(ok).toBe(true);
    });
  });

  it('producción rechaza localhost aunque figure en CORS_ORIGINS (config incorrecta)', () => {
    const merged = mergeCorsOrigins(
      'http://localhost:3000,https://drinkquest.app,http://127.0.0.1:3001,http://10.0.2.2:3000',
      'http://localhost:9999',
      { includeDevOrigins: false, stripDevelopmentOrigins: true },
    );
    expect(merged).toContain('https://drinkquest.app');
    expect(merged).not.toContain('http://localhost:3000');
    expect(merged).not.toContain('http://127.0.0.1:3001');
    expect(merged).not.toContain('http://10.0.2.2:3000');
    expect(merged).not.toContain('http://localhost:9999');

    const opts = buildCorsOptions(
      'production',
      'http://localhost:3000,https://drinkquest.app',
      'https://api.drinkquest.app',
    );
    const originFn = opts.origin as (
      origin: string,
      cb: (err: Error | null, ok?: boolean) => void,
    ) => void;
    originFn('http://localhost:3000', (err, ok) => {
      expect(err).toBeNull();
      expect(ok).toBe(false);
    });
  });

  it('producción rechaza wildcard * explícito', () => {
    expect(() => buildCorsOptions('production', '*', 'https://api.drinkquest.app')).toThrow(
      /wildcard/i,
    );
  });

  it('desarrollo con allow-all sigue abierto; con lista incluye localhost', () => {
    const open = buildCorsOptions('development', '', '');
    expect(open.origin).toBe(true);

    const listed = buildCorsOptions('development', 'https://drinkquest.app', '');
    const originFn = listed.origin as (
      origin: string,
      cb: (err: Error | null, ok?: boolean) => void,
    ) => void;
    originFn('http://localhost:3000', (err, ok) => {
      expect(err).toBeNull();
      expect(ok).toBe(true);
    });
  });

  it('producción usa coincidencia exacta (sin prefijos/comodines parciales)', () => {
    const opts = buildCorsOptions(
      'production',
      'https://drinkquest.app,https://www.drinkquest.app',
      'https://api.drinkquest.app',
    );
    const originFn = opts.origin as (
      origin: string,
      cb: (err: Error | null, ok?: boolean) => void,
    ) => void;
    for (const evil of [
      'https://drinkquest.app.evil.com',
      'https://evil-drinkquest.app',
      'https://www.drinkquest.app.attacker.io',
      'http://drinkquest.app',
    ]) {
      originFn(evil, (err, ok) => {
        expect(err).toBeNull();
        expect(ok).toBe(false);
      });
    }
  });

  describe('isAllowedRequestOrigin (SEC-7A-14)', () => {
    const prodCors = 'https://drinkquest.app,https://www.drinkquest.app';

    it('normaliza Origin en array (proxy / doble cabecera)', () => {
      expect(
        isAllowedRequestOrigin(
          ['https://drinkquest.app', 'https://evil.example'],
          'production',
          prodCors,
          'https://api.drinkquest.app',
        ),
      ).toBe(true);
      expect(
        isAllowedRequestOrigin(
          ['https://evil.example'],
          'production',
          prodCors,
          'https://api.drinkquest.app',
        ),
      ).toBe(false);
    });

    it('sin Origin / vacío → permitido (Android)', () => {
      expect(
        isAllowedRequestOrigin(undefined, 'production', prodCors, 'https://api.drinkquest.app'),
      ).toBe(true);
      expect(isAllowedRequestOrigin(null, 'production', prodCors, 'https://api.drinkquest.app')).toBe(
        true,
      );
      expect(isAllowedRequestOrigin('', 'production', prodCors, 'https://api.drinkquest.app')).toBe(
        true,
      );
    });

    it('producción permite allowlist y rechaza dev/evil', () => {
      expect(
        isAllowedRequestOrigin(
          'https://drinkquest.app',
          'production',
          prodCors,
          'https://api.drinkquest.app',
        ),
      ).toBe(true);
      expect(
        isAllowedRequestOrigin(
          'http://localhost:3000',
          'production',
          prodCors,
          'https://api.drinkquest.app',
        ),
      ).toBe(false);
      expect(
        isAllowedRequestOrigin(
          'https://evil.example',
          'production',
          prodCors,
          'https://api.drinkquest.app',
        ),
      ).toBe(false);
    });

    it('desarrollo allow-all acepta cualquier origen', () => {
      expect(isAllowedRequestOrigin('https://random.dev', 'development', '', '')).toBe(true);
    });
  });

  it('Socket.IO CORS comparte la misma allowlist/credentials que HTTP', () => {
    const http = buildCorsOptions(
      'production',
      'https://drinkquest.app',
      'https://api.drinkquest.app',
    );
    const ws = buildSocketIoCorsOptions(
      'production',
      'https://drinkquest.app',
      'https://api.drinkquest.app',
    );
    expect(ws.credentials).toBe(true);
    expect(typeof ws.origin).toBe('function');
    expect(typeof http.origin).toBe('function');

    const originFn = ws.origin as (
      origin: string | undefined,
      cb: (err: Error | null, ok?: boolean) => void,
    ) => void;
    originFn('https://drinkquest.app', (err, ok) => {
      expect(err).toBeNull();
      expect(ok).toBe(true);
    });
    originFn('http://localhost:3000', (err, ok) => {
      expect(err).toBeNull();
      expect(ok).toBe(false);
    });
    originFn(undefined, (err, ok) => {
      expect(err).toBeNull();
      expect(ok).toBe(true);
    });
  });
});
