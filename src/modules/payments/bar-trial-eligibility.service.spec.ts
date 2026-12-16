import { ConflictException, ForbiddenException } from '@nestjs/common';
import { BarTrialEligibilityStatus } from '@prisma/client';
import { BarTrialEligibilityService } from './bar-trial-eligibility.service';

const BAR = '11111111-1111-4111-8111-111111111111';
const ADMIN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OWNER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

describe('BarTrialEligibilityService', () => {
  it('elegible sin fila', async () => {
    const prisma = {
      barTrialEligibility: {
        findUnique: jest.fn().mockResolvedValue(null),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      barTrialAdminException: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
    };
    const svc = new BarTrialEligibilityService(prisma as any);
    await expect(svc.assertEligibleOrThrow({ barId: BAR })).resolves.toMatchObject({
      eligible: true,
    });
  });

  it('rechaza CONSUMED sin excepción', async () => {
    const prisma = {
      barTrialEligibility: {
        findUnique: jest.fn().mockResolvedValue({
          status: BarTrialEligibilityStatus.CONSUMED,
          trialConsumedAt: new Date(),
        }),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      barTrialAdminException: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
    };
    const svc = new BarTrialEligibilityService(prisma as any);
    await expect(
      svc.assertEligibleOrThrow({ barId: BAR, googlePlaceId: 'places/x' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('BAR no puede auto-conceder excepción', async () => {
    const prisma = {
      bar: {
        findFirst: jest.fn().mockResolvedValue({
          id: BAR,
          googlePlaceId: null,
          ownerUserId: ADMIN,
        }),
      },
    };
    const svc = new BarTrialEligibilityService(prisma as any);
    await expect(
      svc.grantAdminException({
        barId: BAR,
        adminUserId: ADMIN,
        reason: 'Motivo suficiente de excepción',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('admin concede excepción de un solo uso', async () => {
    const prisma = {
      bar: {
        findFirst: jest.fn().mockResolvedValue({
          id: BAR,
          googlePlaceId: 'places/ChIJ',
          ownerUserId: OWNER,
        }),
      },
      barTrialAdminException: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({
          id: 'exc-1',
          expiresAt: new Date('2025-07-01'),
        }),
      },
    };
    const svc = new BarTrialEligibilityService(prisma as any);
    const out = await svc.grantAdminException({
      barId: BAR,
      adminUserId: ADMIN,
      reason: 'Motivo suficiente de excepción',
      validityDays: 14,
    });
    expect(out.id).toBe('exc-1');
    expect(prisma.barTrialAdminException.create).toHaveBeenCalled();
  });
});
