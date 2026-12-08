import { HealthController } from '../health/health.controller';
import { AuthController } from '../../modules/auth/auth.controller';
import { CommercialLeadsController } from '../../modules/commercial-leads/commercial-leads.controller';
import {
  resolveClientIpFromParts,
  resolveThrottleTrackerParts,
  resolveTrustProxyHops,
} from './client-ip.util';

const THROTTLER_LIMIT = 'THROTTLER:LIMIT';
const THROTTLER_TTL = 'THROTTLER:TTL';

describe('SEC-7A-04 trust proxy + rate limit security', () => {
  it('límites auth críticos y leads/health preservados', () => {
    expect(Reflect.getMetadata(THROTTLER_LIMIT + 'default', AuthController.prototype.login)).toBe(
      10,
    );
    expect(
      Reflect.getMetadata(THROTTLER_LIMIT + 'default', AuthController.prototype.register),
    ).toBe(5);
    expect(
      Reflect.getMetadata(THROTTLER_LIMIT + 'default', AuthController.prototype.verifyEmail),
    ).toBe(5);
    expect(
      Reflect.getMetadata(THROTTLER_TTL + 'default', AuthController.prototype.verifyEmail),
    ).toBe(900_000);
    expect(
      Reflect.getMetadata(THROTTLER_LIMIT + 'default', AuthController.prototype.forgotPassword),
    ).toBe(5);
    expect(
      Reflect.getMetadata(THROTTLER_LIMIT + 'default', CommercialLeadsController.prototype.submit),
    ).toBe(5);
    expect(
      Reflect.getMetadata(THROTTLER_LIMIT + 'default', HealthController.prototype.check),
    ).toBe(120);
  });

  it('XFF manipulado hops=0 → mismo ipTracker', () => {
    const keys = new Set<string>();
    for (let i = 0; i < 20; i++) {
      keys.add(
        resolveThrottleTrackerParts(
          {
            socket: { remoteAddress: '203.0.113.200' },
            headers: { 'x-forwarded-for': `${i}.${i}.${i}.${i}` },
            body: {},
          },
          0,
        ).ipTracker,
      );
    }
    expect(keys.size).toBe(1);
  });

  it('hops=1: spoof izquierda no cambia cliente si proxy añade al final', () => {
    expect(resolveClientIpFromParts('10.1.1.1', '8.8.8.8, 203.0.113.55', 1)).toBe(
      '203.0.113.55',
    );
  });

  it('clientes independientes → ipTrackers distintos', () => {
    const t1 = resolveThrottleTrackerParts(
      { socket: { remoteAddress: '203.0.113.1' }, body: {} },
      0,
    );
    const t2 = resolveThrottleTrackerParts(
      { socket: { remoteAddress: '203.0.113.2' }, body: {} },
      0,
    );
    expect(t1.ipTracker).not.toEqual(t2.ipTracker);
  });

  it('política: production exige hops; true rechazado', () => {
    expect(() => resolveTrustProxyHops({ NODE_ENV: 'production' })).toThrow();
    expect(() =>
      resolveTrustProxyHops({ NODE_ENV: 'development', TRUST_PROXY: 'true' }),
    ).toThrow(/TRUST_PROXY=true/);
  });
});
