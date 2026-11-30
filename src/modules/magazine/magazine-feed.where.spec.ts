import { MagazineSection, SubscriptionPlan } from '@prisma/client';
import { buildMagazineUserFeedWhere } from './magazine-feed.where';

describe('buildMagazineUserFeedWhere', () => {
  it('exige barId, local activo y suscripción Legend con promos', () => {
    const now = new Date('2026-10-21T12:00:00.000Z');
    const where = buildMagazineUserFeedWhere(MagazineSection.PARA_DATE, now);
    expect(where).toMatchObject({
      section: MagazineSection.PARA_DATE,
      published: true,
      barId: { not: null },
      bar: {
        isActive: true,
        deletedAt: null,
        subscription: {
          is: {
            promoEnabled: true,
            plan: SubscriptionPlan.LEGEND,
          },
        },
      },
    });
  });
});
