import { MagazineSection, Prisma, SubscriptionPlan } from '@prisma/client';
import { resolveAppNow } from '../../common/time/app-clock.util';
import { activePromoSubscriptionWhere } from '../promotions/utils/promotion-feed-subscription.where';

/** Feed público: solo promos publicadas por un local Legend con suscripción activa o en gracia (sin seeds demo). */
export function buildMagazineUserFeedWhere(
  section: MagazineSection,
  now: Date = resolveAppNow(),
): Prisma.MagazineEditorialWhereInput {
  return {
    section,
    published: true,
    deletedAt: null,
    barId: { not: null },
    bar: {
      deletedAt: null,
      isActive: true,
      subscription: {
        is: {
          ...activePromoSubscriptionWhere(now),
          plan: SubscriptionPlan.LEGEND,
        },
      },
    },
  };
}
