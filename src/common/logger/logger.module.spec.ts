import { buildLoggerTransports } from './logger.module';

describe('LoggerModule transports (SEC-7A-12)', () => {
  it('production usa exclusivamente Console (stdout)', () => {
    const transports = buildLoggerTransports('production');
    expect(transports).toHaveLength(1);
    expect(transports[0].constructor.name).toContain('Console');
  });

  it('non-prod incluye File con rotación acotada', () => {
    const transports = buildLoggerTransports('development');
    expect(transports.length).toBeGreaterThan(1);
    const files = transports.filter((t) => t.constructor.name.includes('File'));
    expect(files.length).toBe(2);
    for (const f of files) {
      const anyT = f as { maxsize?: number; maxFiles?: number };
      expect(anyT.maxsize).toBeGreaterThan(0);
      expect(anyT.maxFiles).toBeGreaterThan(0);
    }
  });
});
