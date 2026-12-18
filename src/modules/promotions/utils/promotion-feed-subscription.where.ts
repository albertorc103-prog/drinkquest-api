import { Prisma } from '@prisma/client';
import { resolveAppNow } from '../../../common/time/app-clock.util';
import { buildActiveSubscriptionWhere } from '../../subscriptions/bar-access.rules';

/** Filtro Prisma: solo bares con suscripción SaaS vigente (incluyendo periodo de gracia DEC-06) que permite promos visibles. */
export function activePromoSubscriptionWhere(
  now: Date = resolveAppNow(),
): Prisma.BarSubscriptionWhereInput {
  return {
    promoEnabled: true,
    ...buildActiveSubscriptionWhere(now),
  };
}
