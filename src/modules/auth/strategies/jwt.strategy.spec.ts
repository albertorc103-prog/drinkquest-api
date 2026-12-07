import { UnauthorizedException } from '@nestjs/common';
import { Role } from '@prisma/client';
import { JwtStrategy } from './jwt.strategy';

describe('JwtStrategy account deletion gates', () => {
  it('3-4. rechaza token con denylist o usuario inexistente', async () => {
    const prisma = {
      user: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
      refreshToken: {
        findFirst: jest.fn().mockResolvedValue({ id: 'rt-1' }),
      },
    };
    const accessRevocation = {
      isRevoked: jest.fn().mockResolvedValue(false),
      isSessionRevoked: jest.fn().mockResolvedValue(false),
    };
    const strategy = new JwtStrategy(
      { getOrThrow: () => 'secret' } as any,
      prisma as any,
      accessRevocation as any,
    );

    await expect(
      strategy.validate({
        sub: 'missing',
        email: 'a@b.c',
        role: Role.USER,
        sv: 0,
      } as any),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    accessRevocation.isRevoked.mockResolvedValue(true);
    await expect(
      strategy.validate({
        sub: 'revoked',
        email: 'a@b.c',
        role: Role.USER,
        sv: 0,
      } as any),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(prisma.user.findFirst).toHaveBeenCalledTimes(1);
  });

  it('8. access token previo se rechaza si está en denylist aunque el JWT no haya expirado', async () => {
    const prisma = {
      user: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'u1',
          email: 'u@dq.app',
          role: Role.USER,
          securityVersion: 0,
        }),
      },
      refreshToken: {
        findFirst: jest.fn().mockResolvedValue({ id: 'rt-1' }),
      },
    };
    const accessRevocation = {
      isRevoked: jest.fn().mockResolvedValue(true),
      isSessionRevoked: jest.fn().mockResolvedValue(false),
    };
    const strategy = new JwtStrategy(
      { getOrThrow: () => 'secret' } as any,
      prisma as any,
      accessRevocation as any,
    );
    await expect(
      strategy.validate({
        sub: 'u1',
        email: 'u@dq.app',
        role: Role.USER,
        sv: 0,
      } as any),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(prisma.user.findFirst).not.toHaveBeenCalled();
  });

  it('SEC-7A-19: access con fid revocado (familia sin refresh activo) → 401', async () => {
    const prisma = {
      user: {
        findFirst: jest.fn(),
      },
      refreshToken: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
    };
    const accessRevocation = {
      isRevoked: jest.fn().mockResolvedValue(false),
      isSessionRevoked: jest.fn().mockResolvedValue(false),
    };
    const strategy = new JwtStrategy(
      { getOrThrow: () => 'secret' } as any,
      prisma as any,
      accessRevocation as any,
    );
    await expect(
      strategy.validate({
        sub: 'u1',
        email: 'u@dq.app',
        role: Role.USER,
        sv: 0,
        fid: '11111111-1111-4111-8111-111111111111',
        jti: 'access-jti',
      } as any),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(prisma.user.findFirst).not.toHaveBeenCalled();
  });
});
