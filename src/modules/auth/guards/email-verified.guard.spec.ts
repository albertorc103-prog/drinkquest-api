import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Role } from '@prisma/client';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { REQUIRE_VERIFIED_EMAIL_KEY } from '../decorators/require-verified-email.decorator';
import { EmailVerificationAccessService } from '../email-verification-access.service';
import { AuthEmailNotVerifiedException } from '../exceptions/auth-email-not-verified.exception';
import { EmailVerifiedGuard } from './email-verified.guard';

function mockContext(user?: { sub: string; role: Role }): ExecutionContext {
  const request: { user?: { sub: string; role: Role } } = { user };
  return {
    getType: () => 'http',
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({
      getRequest: () => request,
    }),
  } as ExecutionContext;
}

describe('EmailVerifiedGuard', () => {
  let guard: EmailVerifiedGuard;
  let reflector: Reflector;
  let emailVerification: { assertEmailVerified: jest.Mock };
  let jwtAuthGuard: { canActivate: jest.Mock };

  beforeEach(() => {
    reflector = new Reflector();
    emailVerification = { assertEmailVerified: jest.fn().mockResolvedValue(undefined) };
    jwtAuthGuard = { canActivate: jest.fn().mockReturnValue(true) };
    guard = new EmailVerifiedGuard(
      reflector,
      emailVerification as unknown as EmailVerificationAccessService,
      jwtAuthGuard as unknown as JwtAuthGuard,
    );
  });

  it('passes when metadata off without calling service', async () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(undefined);
    await expect(guard.canActivate(mockContext({ sub: 'u1', role: Role.USER }))).resolves.toBe(
      true,
    );
    expect(emailVerification.assertEmailVerified).not.toHaveBeenCalled();
  });

  it('delegates to service when metadata on', async () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(true);
    await expect(guard.canActivate(mockContext({ sub: 'u1', role: Role.USER }))).resolves.toBe(
      true,
    );
    expect(emailVerification.assertEmailVerified).toHaveBeenCalledWith('u1', Role.USER);
    expect(jwtAuthGuard.canActivate).not.toHaveBeenCalled();
  });

  it('propagates unverified rejection from service', async () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(true);
    emailVerification.assertEmailVerified.mockRejectedValue(new AuthEmailNotVerifiedException());
    await expect(guard.canActivate(mockContext({ sub: 'u1', role: Role.USER }))).rejects.toBeInstanceOf(
      AuthEmailNotVerifiedException,
    );
  });

  it('runs jwt guard when user absent on request', async () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(true);
    const ctx = mockContext();
    const req = ctx.switchToHttp().getRequest<{ user?: { sub: string; role: Role } }>();
    jwtAuthGuard.canActivate.mockImplementation(() => {
      req.user = { sub: 'u2', role: Role.USER };
      return true;
    });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(jwtAuthGuard.canActivate).toHaveBeenCalled();
    expect(emailVerification.assertEmailVerified).toHaveBeenCalledWith('u2', Role.USER);
  });

  it('throws Unauthorized when metadata on and user still missing after jwt', async () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(true);
    await expect(guard.canActivate(mockContext())).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('uses REQUIRE_VERIFIED_EMAIL_KEY constant', () => {
    expect(REQUIRE_VERIFIED_EMAIL_KEY).toBe('requireVerifiedEmail');
  });
});