import {
  REDACTED,
  REDACTED_EMAIL,
  emailAuditHash,
  installConsoleLogSanitizer,
  redactSensitiveString,
  safeLogJson,
  sanitizeClientDetails,
  sanitizeErrorForLog,
  sanitizeForLog,
} from './log-sanitize.util';

describe('log-sanitize.util (SEC-7A-12)', () => {
  it('redacta secretos directos, JWT, Bearer, Stripe y claves Brevo', () => {
    const jwt =
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signaturepad';
    const out = redactSensitiveString(
      `token=${jwt} Authorization: Bearer ${jwt} key=xkeysib-ABC123DEF456 sk_live_51FakeStripeKey000 password=SuperSecret1!`,
    );
    expect(out).not.toContain(jwt);
    expect(out).not.toContain('xkeysib-ABC123DEF456');
    expect(out).not.toContain('sk_live_51FakeStripeKey000');
    expect(out).toContain(REDACTED);
  });

  it('sustituye emails por marcador opaco (sin hash correlable)', () => {
    const email = 'User.Test@DrinkQuest.app';
    const out = redactSensitiveString(`sent to ${email}`);
    expect(out).not.toContain('User.Test');
    expect(out).not.toContain(emailAuditHash(email));
    expect(out).toContain(REDACTED_EMAIL);
  });

  it('neutraliza inyección de logs por saltos de línea', () => {
    const injected = 'ok\nFAKE EVENT user=admin\r\npassword=leak';
    const out = redactSensitiveString(injected);
    expect(out).not.toMatch(/\n|\r/);
    expect(out).toContain(REDACTED);
  });

  it('redacta URLs de conexión con credenciales', () => {
    const out = redactSensitiveString(
      'db=postgresql://dq:s3cret@db.example:5432/app redis=rediss://default:p@ss@redis:6379/0',
    );
    expect(out).not.toContain('s3cret');
    expect(out).not.toContain(':p@ss@');
    expect(out).toContain(REDACTED);
  });

  it('sanitiza objetos anidados, cookies, FCM/token keys y stack', () => {
    const sanitized = sanitizeForLog({
      event: 'auth',
      password: 'hunter2',
      nested: {
        refreshToken: 'rt_live_abc',
        fcmToken: 'fcm-device-token-value',
        authorization: 'Bearer abc.def',
        cookie: 'sid=abc',
        ok: true,
      },
      headers: { Authorization: 'Bearer xyz', 'content-type': 'application/json' },
      stack: 'Error: leak\n    at secret',
    }) as Record<string, any>;
    expect(sanitized.password).toBe(REDACTED);
    expect(sanitized.nested.refreshToken).toBe(REDACTED);
    expect(sanitized.nested.fcmToken).toBe(REDACTED);
    expect(sanitized.nested.authorization).toBe(REDACTED);
    expect(sanitized.nested.cookie).toBe(REDACTED);
    expect(sanitized.nested.ok).toBe(true);
    expect(sanitized.headers.Authorization).toBe(REDACTED);
    expect(sanitized.stack).toBe(REDACTED);
  });

  it('soporta objetos circulares y límites sin lanzar', () => {
    const a: Record<string, unknown> = { name: 'a' };
    a.self = a;
    expect(() => sanitizeForLog(a)).not.toThrow();
    expect((sanitizeForLog(a) as Record<string, unknown>).self).toBe('[Circular]');

    const deep: any = { v: 0 };
    let cur = deep;
    for (let i = 0; i < 20; i++) {
      cur.next = { v: i + 1 };
      cur = cur.next;
    }
    const deepOut = sanitizeForLog(deep) as any;
    expect(JSON.stringify(deepOut)).toContain('MaxDepth');

    const bigArr = Array.from({ length: 80 }, (_, i) => i);
    const arrOut = sanitizeForLog(bigArr) as unknown[];
    expect(arrOut.length).toBeLessThanOrEqual(51);
  });

  it('sanitiza Error.message, cause anidado y omite stack (Brevo/Stripe/Prisma/Redis/FCM)', () => {
    const prisma = Object.assign(new Error('Unique constraint failed on email user@x.com'), {
      code: 'P2002',
      name: 'PrismaClientKnownRequestError',
      stack: 'Error: secret-stack\n    at Object',
    });
    const root = new Error('outer xkeysib-LEAKED');
    (root as Error & { cause?: unknown }).cause = new Error(
      'redis://:hunter@host:6379 NOAUTH',
    );

    const s = sanitizeErrorForLog(root);
    expect(Object.prototype.hasOwnProperty.call(s, 'stack')).toBe(false);
    expect(JSON.stringify(s)).not.toMatch(/xkeysib-LEAKED/);
    expect(JSON.stringify(s)).not.toMatch(/hunter@host/);
    expect(s.cause?.message).toBeTruthy();

    const p = sanitizeErrorForLog(prisma);
    expect(p.code).toBe('P2002');
    expect(p.message).not.toContain('user@x.com');
    expect(Object.prototype.hasOwnProperty.call(p, 'stack')).toBe(false);
  });

  it('sanitizeClientDetails conserva códigos de negocio y oculta secretos', () => {
    const details = sanitizeClientDetails({
      retry: false,
      codeHint: 'QR_INVALID',
      password: 'nope',
      nested: { token: 'abc', step: 2 },
    });
    expect(details.retry).toBe(false);
    expect(details.codeHint).toBe('QR_INVALID');
    expect(details.password).toBe(REDACTED);
    expect((details.nested as any).token).toBe(REDACTED);
    expect((details.nested as any).step).toBe(2);
  });

  it('safeLogJson no filtra secretos; console sanitizer es idempotente', () => {
    const json = safeLogJson({
      apiKey: 'sk_live_fake',
      email: 'a@b.co',
      body: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.aaa.bbb',
    });
    expect(json).not.toContain('sk_live_fake');
    expect(json).not.toContain('a@b.co');
    expect(json).toContain(REDACTED);

    expect(() => {
      installConsoleLogSanitizer();
      installConsoleLogSanitizer();
    }).not.toThrow();
  });

  it('el sanitizador no falla ante input malicioso / no confiable', () => {
    expect(() => redactSensitiveString('')).not.toThrow();
    expect(() => sanitizeForLog(undefined)).not.toThrow();
    expect(() => sanitizeForLog({ toString: () => { throw new Error('boom'); } })).not.toThrow();
  });
});
