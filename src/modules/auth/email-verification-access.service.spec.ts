import { UnauthorizedException } from '@nestjs/common';
import { Role } from '@prisma/client';
import { AppException } from '../../common/errors/app-exception';
import { EmailVerificationAccessService } from './email-verification-access.service';
import { AuthEmailNotVerifiedException } from './exceptions/auth-email-not-verified.exception';

describe('EmailVerificationAccessService', () => {
  let service: EmailVerificationAccessService;
  let prisma: { user: { findFirst: jest.Mock } };

  beforeEach(() => {
    prisma = {
      user: {
        findFirst: jest.fn(),
      },
    };
    service = new EmailVerificationAccessService(prisma as never);
  });

  it('allows verified user', async () => {
    prisma.user.findFirst.mockResolvedValue({ emailVerified: true, role: Role.USER });
    await expect(service.assertEmailVerified('u1')).resolves.toBeUndefined();
  });

  it('throws AUTH_EMAIL_NOT_VERIFIED when unverified', async () => {
    prisma.user.findFirst.mockResolvedValue({ emailVerified: false, role: Role.USER });
    await expect(service.assertEmailVerified('u1')).rejects.toMatchObject({
      code: 'AUTH_EMAIL_NOT_VERIFIED',
    });
    await expect(service.assertEmailVerified('u1')).rejects.toBeInstanceOf(
      AuthEmailNotVerifiedException,
    );
  });

  it('exempts ADMIN from DB role even with unverified flag', async () => {
    prisma.user.findFirst.mockResolvedValue({ emailVerified: false, role: Role.ADMIN });
    await expect(service.assertEmailVerified('admin-1', Role.USER)).resolves.toBeUndefined();
  });

  it('exempts SUPER_ADMIN when roleHint is admin after DB recheck', async () => {
    prisma.user.findFirst.mockResolvedValue({ emailVerified: false, role: Role.SUPER_ADMIN });
    await expect(
      service.assertEmailVerified('sa-1', Role.SUPER_ADMIN),
    ).resolves.toBeUndefined();
    expect(prisma.user.findFirst).toHaveBeenCalledTimes(1);
  });

  it('throws when user missing', async () => {
    prisma.user.findFirst.mockResolvedValue(null);
    await expect(service.assertEmailVerified('missing')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('returns 503 AUTH_EMAIL_VERIFICATION_UNAVAILABLE on PG error', async () => {
    prisma.user.findFirst.mockRejectedValue(new Error('connection refused'));
    await expect(service.assertEmailVerified('u1')).rejects.toMatchObject({
      code: 'AUTH_EMAIL_VERIFICATION_UNAVAILABLE',
    });
    await expect(service.assertEmailVerified('u1')).rejects.toBeInstanceOf(AppException);
  });

  it('requiresVerifiedForWsEvent matches typing, send_message, toggle_reaction only', () => {
    expect(service.requiresVerifiedForWsEvent('typing')).toBe(true);
    expect(service.requiresVerifiedForWsEvent('send_message')).toBe(true);
    expect(service.requiresVerifiedForWsEvent('toggle_reaction')).toBe(true);
    expect(service.requiresVerifiedForWsEvent('join_room')).toBe(false);
    expect(service.requiresVerifiedForWsEvent('read_message')).toBe(false);
    expect(service.requiresVerifiedForWsEvent('read_room')).toBe(false);
  });
});