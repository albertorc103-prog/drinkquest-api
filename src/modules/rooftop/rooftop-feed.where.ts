import {
  Prisma,
  RooftopPackageApprovalStatus,
  RooftopPackageStatus,
  RooftopVerificationStatus,
  SubscriptionPlan,
} from '@prisma/client';
import { resolveAppNow } from '../../common/time/app-clock.util';
import { buildActivePlanSubscriptionWhere } from '../subscriptions/bar-access.rules';

/** Filtro Prisma alineado con GET /rooftop/feed (paquetes aprobados no vencidos). */
export function buildRooftopUserFeedWhere(
  now: Date = resolveAppNow(),
): Prisma.BarRooftopPackageWhereInput {
  return {
    deletedAt: null,
    approvalStatus: RooftopPackageApprovalStatus.APPROVED,
    status: RooftopPackageStatus.ACTIVE,
    endsAt: { gt: now },
    bar: {
      deletedAt: null,
      isActive: true,
      rooftopStatus: RooftopVerificationStatus.APPROVED,
      hasOutdoorSpace: true,
      subscription: {
        is: buildActivePlanSubscriptionWhere(SubscriptionPlan.LEGEND, now),
      },
    },
  };
}
