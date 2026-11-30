import { UnauthorizedException } from '@nestjs/common';
import { Role } from '@prisma/client';
import { JwtStrategy } from './jwt.strategy';

describe('JwtStrategy account deletion gates', () => {
  it('3-4. rechaza token con denylist o usuario inexistente', async () => {
    const prisma = {
      user: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
    };
    const accessRevocation = {
      isRevoked: jest.fn().mockResolvedValue(false),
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
    };
    const accessRevocation = {
      isRevoked: jest.fn().mockResolvedValue(true),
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
});
