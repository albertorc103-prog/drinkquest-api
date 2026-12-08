import { Role } from '@prisma/client';
import { AuthService } from './auth.service';

/**
 * D.14: register dispara verificación de email en fire-and-forget.
 * El rechazo no debe tumbar tokens ni generar unhandledRejection.
 */
describe('AuthService.register email queue (D.14)', () => {
  function buildService(overrides?: { queueReject?: boolean }) {
    const prisma: any = {
      $transaction: jest.fn(async (fn: any) =>
        fn({
          user: {
            findUnique: jest.fn().mockResolvedValue(null),
            create: jest.fn().mockResolvedValue({
              id: 'u-new',
              email: 'new@example.com',
              role: Role.USER,
            }),
          },
        }),
      ),
      user: {
        findUnique: jest.fn().mockResolvedValue(null),
      },
    };

    const service = new AuthService(
      prisma,
      { signAsync: jest.fn() } as any,
      { get: jest.fn() } as any,
      {
        isConfigured: jest.fn().mockReturnValue(true),
        dispatchEmailVerification: jest.fn(),
      } as any,
      {} as any,
      { buildClaimsForUser: jest.fn().mockResolvedValue({}) } as any,
      { assertEmailAvailableForRegistration: jest.fn() } as any,
      {} as any,
      undefined,
    );

    const queueSpy = jest.spyOn(service as any, 'queueEmailVerification');
    if (overrides?.queueReject) {
      queueSpy.mockRejectedValue(new Error('smtp down'));
    } else {
      queueSpy.mockResolvedValue(undefined);
    }

    jest.spyOn(service as any, 'issueTokensForUser').mockResolvedValue({
      accessToken: 'a',
      refreshToken: 'r',
      user: { id: 'u-new', email: 'new@example.com', role: Role.USER },
    });

    return { service, queueSpy };
  }

  it('register emite tokens aunque queueEmailVerification rechace (catch externo)', async () => {
    const { service, queueSpy } = buildService({ queueReject: true });
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);

    try {
      const result = await service.register({
        email: 'new@example.com',
        password: 'Password1!',
        displayName: 'New',
        role: Role.USER,
        birthDate: '1990-01-01',
        adultConfirmed: true,
      } as any);

      await new Promise((r) => setImmediate(r));

      expect(result.accessToken).toBe('a');
      expect(queueSpy).toHaveBeenCalledWith('u-new', 'new@example.com');
      expect(unhandled).toHaveLength(0);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('queueEmailVerification resuelve tras fallo de createVerificationToken', async () => {
    const service = new AuthService(
      {} as any,
      {} as any,
      { get: jest.fn() } as any,
      { isConfigured: jest.fn(), dispatchEmailVerification: jest.fn() } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      undefined,
    );

    jest
      .spyOn(service as any, 'createVerificationToken')
      .mockRejectedValue(new Error('db down'));
    const warn = jest.spyOn((service as any).logger, 'warn').mockImplementation();

    await expect(
      (service as any).queueEmailVerification('u1', 'a@b.com'),
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
