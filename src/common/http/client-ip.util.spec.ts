import {
  accountEmailTrackerKey,
  expressTrustProxySetting,
  normalizeAuthEmail,
  normalizeIpAddress,
  resolveClientIp,
  resolveClientIpFromParts,
  resolveThrottleTrackerParts,
  resolveTrustProxyHops,
} from './client-ip.util';

describe('client-ip.util (SEC-7A-04)', () => {
  describe('resolveTrustProxyHops', () => {
    it('development default hops=0 (petición directa)', () => {
      expect(resolveTrustProxyHops({ NODE_ENV: 'development' })).toEqual({
        hops: 0,
        source: 'development_default',
      });
    });

    it('acepta TRUST_PROXY_HOPS entero 0..5', () => {
      expect(
        resolveTrustProxyHops({ NODE_ENV: 'production', TRUST_PROXY_HOPS: '1' }),
      ).toEqual({ hops: 1, source: 'explicit_hops' });
      expect(
        resolveTrustProxyHops({ NODE_ENV: 'production', TRUST_PROXY_HOPS: '5' }),
      ).toEqual({ hops: 5, source: 'explicit_hops' });
    });

    it('rechaza TRUST_PROXY=true y production sin hops (fail-closed / deploy block)', () => {
      expect(() =>
        resolveTrustProxyHops({ NODE_ENV: 'production', TRUST_PROXY: 'true' }),
      ).toThrow(/TRUST_PROXY=true|Despliegue bloqueado|Deploy blocked/i);
      expect(() => resolveTrustProxyHops({ NODE_ENV: 'production' })).toThrow(
        /TRUST_PROXY_HOPS is required|Deploy blocked/,
      );
    });

    it('rechaza hops inválidos (no entero / fuera de rango)', () => {
      expect(() =>
        resolveTrustProxyHops({ NODE_ENV: 'production', TRUST_PROXY_HOPS: '1.5' }),
      ).toThrow();
      expect(() =>
        resolveTrustProxyHops({ NODE_ENV: 'production', TRUST_PROXY_HOPS: '6' }),
      ).toThrow(/out of range/);
    });
  });

  describe('resolveClientIpFromParts / cabeceras', () => {
    it('hops=0 ignora XFF manipulado', () => {
      expect(
        resolveClientIpFromParts('203.0.113.50', '198.51.100.1, 203.0.113.9', 0),
      ).toBe('203.0.113.50');
    });

    it('hops=1 y hops=2 con distintas cantidades de proxies', () => {
      expect(
        resolveClientIpFromParts('10.0.0.2', '198.51.100.1, 203.0.113.77', 1),
      ).toBe('203.0.113.77');
      expect(
        resolveClientIpFromParts(
          '10.0.0.1',
          '198.51.100.9, 203.0.113.10, 10.20.0.5',
          2,
        ),
      ).toBe('203.0.113.10');
    });

    it('IPv4-mapped IPv6 y normalización', () => {
      expect(normalizeIpAddress('::ffff:203.0.113.5')).toBe('203.0.113.5');
      expect(normalizeIpAddress('2001:db8::1%eth0')).toBe('2001:db8::1');
    });

    it('cabeceras XFF malformadas no rompen ni inventan IP', () => {
      expect(
        resolveClientIpFromParts('203.0.113.8', 'not-an-ip, ???, 203.0.113.9', 1),
      ).toBe('203.0.113.9');
      expect(normalizeIpAddress('javascript:alert(1)')).toBe('unknown');
    });
  });

  describe('resolveClientIp ignora X-Real-IP / Forwarded', () => {
    it('hops=0 solo socket aunque existan X-Real-IP y Forwarded', () => {
      const req = {
        ip: '198.51.100.1',
        socket: { remoteAddress: '203.0.113.99' },
        headers: {
          'x-forwarded-for': '198.51.100.1',
          'x-real-ip': '8.8.8.8',
          forwarded: 'for=8.8.8.8',
        },
      };
      expect(resolveClientIp(req as any, 0)).toBe('203.0.113.99');
    });
  });

  describe('límites independientes IP vs cuenta', () => {
    it('misma IP + emails distintos → mismo ipTracker, accountTracker distinto', () => {
      const a = resolveThrottleTrackerParts(
        {
          socket: { remoteAddress: '203.0.113.1' },
          body: { email: 'A@Example.com' },
        },
        0,
      );
      const b = resolveThrottleTrackerParts(
        {
          socket: { remoteAddress: '203.0.113.1' },
          body: { email: 'b@example.com' },
        },
        0,
      );
      expect(a.ipTracker).toBe(b.ipTracker);
      expect(a.ipTracker).toBe('ip:203.0.113.1');
      expect(a.accountTracker).not.toEqual(b.accountTracker);
      expect(a.accountTracker).toBe(accountEmailTrackerKey(normalizeAuthEmail('A@Example.com')));
      expect(JSON.stringify(a)).not.toContain('A@Example.com');
    });

    it('mismo email + IPs distintas → mismo accountTracker, ipTracker distinto', () => {
      const a = resolveThrottleTrackerParts(
        { socket: { remoteAddress: '203.0.113.1' }, body: { email: 'user@x.com' } },
        0,
      );
      const b = resolveThrottleTrackerParts(
        { socket: { remoteAddress: '203.0.113.2' }, body: { email: 'user@x.com' } },
        0,
      );
      expect(a.accountTracker).toBe(b.accountTracker);
      expect(a.ipTracker).not.toEqual(b.ipTracker);
    });

    it('userId solo desde JWT validado (opts), no desde body spoof', () => {
      const spoofed = resolveThrottleTrackerParts(
        {
          socket: { remoteAddress: '203.0.113.1' },
          body: { email: 'x@y.com', sub: 'attacker-id' },
        },
        0,
      );
      expect(spoofed.accountTracker).toMatch(/^acct:/);

      const jwt = resolveThrottleTrackerParts(
        { socket: { remoteAddress: '203.0.113.1' }, body: { email: 'x@y.com' } },
        0,
        { validatedUserId: 'real-user-id' },
      );
      expect(jwt.accountTracker).toBe('user:real-user-id');
    });

    it('normalización email alineada con Auth', () => {
      expect(normalizeAuthEmail('  Foo@Bar.COM ')).toBe('foo@bar.com');
      expect(accountEmailTrackerKey('foo@bar.com')).toBe(
        accountEmailTrackerKey(normalizeAuthEmail('  Foo@Bar.COM ')),
      );
    });
  });

  it('expressTrustProxySetting solo enteros 0..5', () => {
    expect(expressTrustProxySetting(0)).toBe(0);
    expect(() => expressTrustProxySetting(99)).toThrow();
  });
});
