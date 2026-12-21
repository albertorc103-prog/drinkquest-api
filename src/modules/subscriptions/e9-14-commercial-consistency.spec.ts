import { BadRequestException, ConflictException, HttpStatus } from '@nestjs/common';
import {
  MagazineSection,
  Role,
  SubscriptionPlan,
  SubscriptionStatus,
} from '@prisma/client';
import { evaluatePromotionsAccess, evaluateQrAccess, evaluateSubscriptionActive } from './bar-access.rules';
import { BarAccessService } from './bar-access.service';
import { BarAccessStateService } from './bar-access-state.service';
import { AdminSubscriptionsService } from './admin-subscriptions.service';
import { BarSubscriptionService } from './bar-subscription.service';
import { SubscriptionCancellationService } from './subscription-cancellation.service';
import { SubscriptionProviderCancellationPort } from './subscription-provider-cancellation.port';
import { BarAccessDenialReason } from './enums/bar-access-denial-reason.enum';
import { BarAccessDeniedException } from './exceptions/bar-access-denied.exception';
import {
  commercialBenefitsDuringGrace,
  isGraceActive,
} from '../payments/stripe-commercial-policy.util';
import { resolveDrinkQuestCommercialState } from '../payments/stripe-commercial-state.util';
import { resolveInvoiceSubscriptionId } from '../payments/stripe-ownership.util';
import { StripeSubscriptionSyncService } from '../payments/stripe-subscription-sync.service';
import {
  BAR_A,
  localRow,
  makeConfigMock,
  makePrismaMock,
  stripeSubscription,
} from '../payments/stripe-ownership.mock';
import { activePromoSubscriptionWhere } from '../promotions/utils/promotion-feed-subscription.where';
import { isSubscriptionActiveForPromoFeed } from '../promotions/utils/promotion-client-feed.util';
import { buildRooftopUserFeedWhere } from '../rooftop/rooftop-feed.where';
import { buildMagazineUserFeedWhere } from '../magazine/magazine-feed.where';
import { SpecialDrinksFeedService } from '../special-drinks/special-drinks-feed.service';
import { VenueEventsFeedService } from '../venue-events/venue-events-feed.service';
import { ReservationsService } from '../reservations/reservations.service';
import { BarMissionsService } from '../bar-missions/bar-missions.service';
import { BarMapService } from '../bars/bar-map.service';
import { FeedService } from '../feed/feed.service';
import { GlobalEventsService } from '../global-events/global-events.service';
import { PlaceBarDrinksService } from '../place-visits/place-bar-drinks.service';
import { MagazineService } from '../magazine/magazine.service';
import { BarsService } from '../bars/bars.service';
import { BarsController } from '../bars/bars.controller';
import { QrService } from '../qr/qr.service';
import { BarAccountDeletionService } from '../users/bar-account-deletion.service';

const verifyPasswordMock = jest.fn();
jest.mock('../../common/utils/crypto.util', () => ({
  verifyPassword: (...args: unknown[]) => verifyPasswordMock(...args),
}));

describe('E.9.14 — Consistencia comercial y entitlements (DEF-01..DEF-07)', () => {
  const NOW = new Date('2026-06-15T12:00:00.000Z');
  const FUTURE = new Date('2026-07-15T12:00:00.000Z');
  const PAST = new Date('2026-06-01T12:00:00.000Z');
  const GRACE_ACTIVE = new Date('2026-06-20T12:00:00.000Z');
  const GRACE_EXPIRED = new Date('2026-06-10T12:00:00.000Z');

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
    verifyPasswordMock.mockReset();
    verifyPasswordMock.mockResolvedValue(true);
    delete process.env.DRINKQUEST_IT_CLOCK_ENABLED;
    delete process.env.DRINKQUEST_IT_CLOCK_OFFSET_MS;
    delete process.env.DRINKQUEST_IT_ALLOW_PROD_CLOCK;
    delete process.env.DRINKQUEST_IT_DISABLE_SUBSCRIPTION_CANCELLATION_WORKER;
    delete process.env.BAR_HARD_DELETE_ALLOW_STRIPE_LINKED;
    delete process.env.STRIPE_CANCEL_IMPLEMENTED;
  });

  afterEach(() => {
    jest.useRealTimers();
    delete process.env.DRINKQUEST_IT_CLOCK_ENABLED;
    delete process.env.DRINKQUEST_IT_CLOCK_OFFSET_MS;
    delete process.env.DRINKQUEST_IT_ALLOW_PROD_CLOCK;
    delete process.env.DRINKQUEST_IT_DISABLE_SUBSCRIPTION_CANCELLATION_WORKER;
    delete process.env.BAR_HARD_DELETE_ALLOW_STRIPE_LINKED;
    delete process.env.STRIPE_CANCEL_IMPLEMENTED;
  });

  describe('DEF-01: Feeds públicos respetan periodo de gracia DEC-06 y filtran suscripción vigente', () => {
    it('activePromoSubscriptionWhere incluye PAST_DUE con graceEndsAt >= now', () => {
      const where = activePromoSubscriptionWhere(NOW);
      expect(where.promoEnabled).toBe(true);
      expect(where.OR).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            status: SubscriptionStatus.PAST_DUE,
            graceEndsAt: { gte: NOW },
          }),
        ]),
      );
    });

    it('isSubscriptionActiveForPromoFeed permite PAST_DUE en gracia para INTERMEDIATE/LEGEND y bloquea primer cobro fallido o gracia vencida', () => {
      // Gracia vigente (INTERMEDIATE / LEGEND con promoEnabled=true)
      expect(
        isSubscriptionActiveForPromoFeed(
          {
            status: SubscriptionStatus.PAST_DUE,
            promoEnabled: true,
            trialEndsAt: null,
            currentPeriodEnd: PAST,
            graceEndsAt: GRACE_ACTIVE,
          } as any,
          NOW,
        ),
      ).toBe(true);

      // EXPLORER en gracia: promoEnabled=false -> bloqueado
      expect(
        isSubscriptionActiveForPromoFeed(
          {
            status: SubscriptionStatus.PAST_DUE,
            promoEnabled: false,
            trialEndsAt: null,
            currentPeriodEnd: PAST,
            graceEndsAt: GRACE_ACTIVE,
          } as any,
          NOW,
        ),
      ).toBe(false);

      // Primer cobro post-trial rechazado (PAST_DUE sin graceEndsAt) -> bloqueado
      expect(
        isSubscriptionActiveForPromoFeed(
          {
            status: SubscriptionStatus.PAST_DUE,
            promoEnabled: true,
            trialEndsAt: PAST,
            currentPeriodEnd: PAST,
            graceEndsAt: null,
          } as any,
          NOW,
        ),
      ).toBe(false);

      // Gracia vencida -> bloqueado
      expect(
        isSubscriptionActiveForPromoFeed(
          {
            status: SubscriptionStatus.PAST_DUE,
            promoEnabled: true,
            trialEndsAt: null,
            currentPeriodEnd: PAST,
            graceEndsAt: GRACE_EXPIRED,
          } as any,
          NOW,
        ),
      ).toBe(false);
    });

    it('buildRooftopUserFeedWhere y buildMagazineUserFeedWhere incluyen LEGEND PAST_DUE en gracia', () => {
      const rooftopWhere: any = buildRooftopUserFeedWhere(NOW);
      const rooftopSub = rooftopWhere.bar.subscription.is ?? rooftopWhere.bar.subscription;
      expect(rooftopSub.plan).toBe(SubscriptionPlan.LEGEND);
      expect(rooftopSub.OR).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            status: SubscriptionStatus.PAST_DUE,
            graceEndsAt: { gte: NOW },
          }),
        ]),
      );

      const magWhere: any = buildMagazineUserFeedWhere(MagazineSection.STRONG, NOW);
      expect(magWhere.bar.subscription.is.plan).toBe(SubscriptionPlan.LEGEND);
      expect(magWhere.bar.subscription.is.OR).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            status: SubscriptionStatus.PAST_DUE,
            graceEndsAt: { gte: NOW },
          }),
        ]),
      );
    });

    it('SpecialDrinksFeedService incluye INTERMEDIATE y LEGEND en gracia', async () => {
      const findMany = jest.fn().mockResolvedValue([]);
      const count = jest.fn().mockResolvedValue(0);
      const service = new SpecialDrinksFeedService({
        barSpecialDrink: { findMany, count, groupBy: jest.fn().mockResolvedValue([]) },
      } as any);

      await service.listForUsers(1, 20);
      const where = findMany.mock.calls[0][0].where;
      const subWhere = where.bar.subscription.is ?? where.bar.subscription;
      expect(subWhere.plan).toEqual({ in: [SubscriptionPlan.INTERMEDIATE, SubscriptionPlan.LEGEND] });
      expect(subWhere.OR).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            status: SubscriptionStatus.PAST_DUE,
            graceEndsAt: { gte: NOW },
          }),
        ]),
      );
    });

    it('VenueEventsFeedService exige suscripción LEGEND vigente (incluyendo gracia)', async () => {
      const updateMany = jest.fn().mockResolvedValue({ count: 0 });
      const findMany = jest.fn().mockResolvedValue([]);
      const count = jest.fn().mockResolvedValue(0);
      const service = new VenueEventsFeedService({
        barVenueEvent: { updateMany, findMany, count },
      } as any);

      await service.listForUsers(1, 20);
      const where = findMany.mock.calls[0][0].where;
      expect(where.bar.subscription).toBeDefined();
      const subWhere = where.bar.subscription.is ?? where.bar.subscription;
      expect(subWhere.plan).toBe(SubscriptionPlan.LEGEND);
      expect(subWhere.OR).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            status: SubscriptionStatus.PAST_DUE,
            graceEndsAt: { gte: NOW },
          }),
        ]),
      );
    });

    it('ReservationsService.listBookableBars y BarMissionsService.listActiveForUser exigen LEGEND vigente con gracia', async () => {
      const barFindMany = jest.fn().mockResolvedValue([]);
      const resService = new ReservationsService(
        { bar: { findMany: barFindMany } } as any,
        {} as any,
        {} as any,
        {} as any,
      );
      await resService.listBookableBars();
      const resSub =
        barFindMany.mock.calls[0][0].where.subscription.is ??
        barFindMany.mock.calls[0][0].where.subscription;
      expect(resSub.plan).toBe(SubscriptionPlan.LEGEND);
      expect(resSub.OR).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            status: SubscriptionStatus.PAST_DUE,
            graceEndsAt: { gte: NOW },
          }),
        ]),
      );

      const seasonFindMany = jest.fn().mockResolvedValue([]);
      const missionService = new BarMissionsService(
        { barMissionSeason: { findMany: seasonFindMany } } as any,
        {} as any,
        {} as any,
        {} as any,
      );
      await missionService.listActiveForUser('user-1');
      const missionSub =
        seasonFindMany.mock.calls[0][0].where.bar.subscription.is ??
        seasonFindMany.mock.calls[0][0].where.bar.subscription;
      expect(missionSub.plan).toBe(SubscriptionPlan.LEGEND);
      expect(missionSub.OR).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            status: SubscriptionStatus.PAST_DUE,
            graceEndsAt: { gte: NOW },
          }),
        ]),
      );
    });
  });

  describe('DEF-02: Selects de suscripción incluyen graceEndsAt en mapa, feed social, eventos globales y place-visits', () => {
    it('BarMapService selecciona graceEndsAt y mantiene los 3 planes en gracia (con legendBoost solo en LEGEND)', async () => {
      const findMany = jest.fn().mockResolvedValue([
        {
          id: 'bar-exp',
          businessName: 'Exp',
          slug: 'exp',
          description: null,
          address: null,
          city: 'CDMX',
          phone: null,
          latitude: 19.4,
          longitude: -99.1,
          logoUrl: null,
          bannerUrl: null,
          openingHours: null,
          subscription: {
            status: SubscriptionStatus.PAST_DUE,
            plan: SubscriptionPlan.EXPLORER,
            trialEndsAt: null,
            currentPeriodEnd: PAST,
            canceledAt: null,
            graceEndsAt: GRACE_ACTIVE,
            qrEnabled: true,
            promoEnabled: false,
          },
        },
        {
          id: 'bar-mid',
          businessName: 'Mid',
          slug: 'mid',
          description: null,
          address: null,
          city: 'CDMX',
          phone: null,
          latitude: 19.4,
          longitude: -99.1,
          logoUrl: null,
          bannerUrl: null,
          openingHours: null,
          subscription: {
            status: SubscriptionStatus.PAST_DUE,
            plan: SubscriptionPlan.INTERMEDIATE,
            trialEndsAt: null,
            currentPeriodEnd: PAST,
            canceledAt: null,
            graceEndsAt: GRACE_ACTIVE,
            qrEnabled: true,
            promoEnabled: true,
          },
        },
        {
          id: 'bar-leg',
          businessName: 'Leg',
          slug: 'leg',
          description: null,
          address: null,
          city: 'CDMX',
          phone: null,
          latitude: 19.4,
          longitude: -99.1,
          logoUrl: null,
          bannerUrl: null,
          openingHours: null,
          subscription: {
            status: SubscriptionStatus.PAST_DUE,
            plan: SubscriptionPlan.LEGEND,
            trialEndsAt: null,
            currentPeriodEnd: PAST,
            canceledAt: null,
            graceEndsAt: GRACE_ACTIVE,
            qrEnabled: true,
            promoEnabled: true,
          },
        },
      ]);
      const service = new BarMapService({ bar: { findMany } } as any);
      const res = await service.featuredBars({});
      expect(findMany.mock.calls[0][0].select.subscription.select.graceEndsAt).toBe(true);
      expect(res.items.map((i) => ({ id: i.id, legendBoost: i.legendBoost }))).toEqual([
        { id: 'bar-leg', legendBoost: true },
        { id: 'bar-exp', legendBoost: false },
        { id: 'bar-mid', legendBoost: false },
      ]);
    });

    it('FeedService.resolveLegendTaggedBarMeta selecciona graceEndsAt', async () => {
      const findFirst = jest.fn().mockResolvedValue({
        id: 'bar-leg',
        businessName: 'Leg',
        slug: 'leg',
        subscription: {
          status: SubscriptionStatus.PAST_DUE,
          plan: SubscriptionPlan.LEGEND,
          trialEndsAt: null,
          currentPeriodEnd: PAST,
          canceledAt: null,
          graceEndsAt: GRACE_ACTIVE,
          qrEnabled: true,
          promoEnabled: true,
        },
      });
      const service = new FeedService(
        { bar: { findFirst } } as any,
        {} as any,
        {} as any,
        {} as any,
      );
      const meta = await service.resolveLegendTaggedBarMeta('bar-leg');
      expect(findFirst.mock.calls[0][0].select.subscription.select.graceEndsAt).toBe(true);
      expect(meta).toMatchObject({ taggedBarId: 'bar-leg' });
    });

    it('GlobalEventsService.listEligibleLegendBars y PlaceBarDrinksService.listForBar seleccionan graceEndsAt', async () => {
      const geFindMany = jest.fn().mockResolvedValue([]);
      const geService = new GlobalEventsService(
        { bar: { findMany: geFindMany } } as any,
        {} as any,
        {} as any,
      );
      await geService.listEligibleLegendBars();
      expect(geFindMany.mock.calls[0][0].select.subscription.select.graceEndsAt).toBe(true);

      const pbFindFirst = jest.fn().mockResolvedValue({
        id: 'bar-1',
        businessName: 'Bar 1',
        subscription: {
          status: SubscriptionStatus.PAST_DUE,
          plan: SubscriptionPlan.EXPLORER,
          trialEndsAt: null,
          currentPeriodEnd: PAST,
          canceledAt: null,
          graceEndsAt: GRACE_ACTIVE,
          qrEnabled: true,
          promoEnabled: false,
        },
      });
      const pbService = new PlaceBarDrinksService({
        bar: { findFirst: pbFindFirst },
        barSpecialDrink: { findMany: jest.fn().mockResolvedValue([]) },
        barMenuItem: { findMany: jest.fn().mockResolvedValue([]) },
      } as any);
      const drinks = await pbService.listForBar('bar-1');
      expect(pbFindFirst.mock.calls[0][0].select.subscription.select.graceEndsAt).toBe(true);
      expect(drinks.drinkQuestPartner).toBe(true);
    });
  });

  describe('DEF-03: Endpoints de beneficios verifican suscripción vigente además del plan sin bloquear pagos/cuenta', () => {
    it('MagazineService bloquea LEGEND con suscripción CANCELED/GRACE_EXPIRED pero permite en gracia', async () => {
      const inactiveSub = {
        status: SubscriptionStatus.CANCELED,
        plan: SubscriptionPlan.LEGEND,
        trialEndsAt: null,
        currentPeriodEnd: PAST,
        canceledAt: PAST,
        graceEndsAt: null,
        qrEnabled: false,
        promoEnabled: false,
      };
      const prismaMock: any = {
        bar: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'bar-leg',
            ownerUserId: 'owner-1',
            businessName: 'Leg',
            isActive: true,
            deletedAt: null,
          }),
        },
        barSubscription: { findUnique: jest.fn().mockResolvedValue(inactiveSub) },
        magazineEditorial: { findMany: jest.fn().mockResolvedValue([]) },
      };
      const barAccess = new BarAccessService(prismaMock);
      const magazine = new MagazineService(prismaMock, barAccess, {} as any);

      await expect(magazine.listStrongForBarOwner('owner-1')).rejects.toBeInstanceOf(
        BarAccessDeniedException,
      );
      await expect(magazine.listParaDateForBarOwner('owner-1')).rejects.toBeInstanceOf(
        BarAccessDeniedException,
      );

      prismaMock.barSubscription.findUnique.mockResolvedValue({
        ...inactiveSub,
        status: SubscriptionStatus.PAST_DUE,
        graceEndsAt: GRACE_ACTIVE,
        qrEnabled: true,
        promoEnabled: true,
      });
      await expect(magazine.listStrongForBarOwner('owner-1')).resolves.toBeDefined();
    });

    it('BarsService bloquea hasOutdoorSpace y setMenuItem con suscripción vencida/cancelada, pero permite editar perfil básico y dashboard', async () => {
      const barRow = {
        id: 'bar-1',
        ownerUserId: 'owner-1',
        businessName: 'Bar 1',
        rooftopStatus: 'NONE',
        menuItems: [],
      };
      const expiredSub = {
        status: SubscriptionStatus.SUSPENDED,
        plan: SubscriptionPlan.LEGEND,
        trialEndsAt: null,
        currentPeriodEnd: PAST,
        canceledAt: null,
        graceEndsAt: null,
        qrEnabled: false,
        promoEnabled: false,
      };
      const prismaMock: any = {
        bar: {
          findFirst: jest.fn().mockResolvedValue(barRow),
          update: jest.fn().mockResolvedValue(barRow),
        },
        barSubscription: { findUnique: jest.fn().mockResolvedValue(expiredSub) },
        barMenuItem: { upsert: jest.fn() },
      };
      const storageLifecycle: any = {
        runWithAttachGate: jest.fn(async (_urls: unknown, fn: (tx: any) => Promise<unknown>) =>
          fn(prismaMock),
        ),
      };
      const barsService = new BarsService(prismaMock, storageLifecycle);

      await expect(
        barsService.updateProfile('owner-1', { hasOutdoorSpace: true }),
      ).rejects.toBeInstanceOf(BarAccessDeniedException);
      await expect(
        barsService.setMenuItem('owner-1', 'drink-1', true, false),
      ).rejects.toBeInstanceOf(BarAccessDeniedException);

      // Perfil básico y dashboard siguen operativos para recuperación/cuenta
      await expect(
        barsService.updateProfile('owner-1', { phone: '555-0000' }),
      ).resolves.toBeDefined();
      await expect(barsService.dashboard('owner-1')).resolves.toMatchObject({ bar: barRow });
    });

    it('BarsController.seedMenu bloquea suscripción no vigente', async () => {
      const prismaMock: any = {
        barSubscription: {
          findUnique: jest.fn().mockResolvedValue({
            status: SubscriptionStatus.CANCELED,
            plan: SubscriptionPlan.INTERMEDIATE,
            trialEndsAt: null,
            currentPeriodEnd: PAST,
            canceledAt: PAST,
            graceEndsAt: null,
            qrEnabled: false,
            promoEnabled: false,
          }),
        },
        drink: { findMany: jest.fn().mockResolvedValue([]) },
      };
      const controller = new BarsController(
        { getByOwner: jest.fn().mockResolvedValue({ id: 'bar-1' }), seedDefaultMenu: jest.fn() } as any,
        prismaMock,
        {} as any,
        {} as any,
      );
      await expect(controller.seedMenu({ sub: 'owner-1' } as any)).rejects.toBeInstanceOf(
        BarAccessDeniedException,
      );
    });

    it('QrService.analytics bloquea suscripción expirada/cancelada y devuelve planTier correcto por los 3 planes en gracia/activo', async () => {
      const prismaMock: any = {
        barSubscription: { findUnique: jest.fn() },
        qrSession: { findMany: jest.fn().mockResolvedValue([]) },
      };
      const qr = new QrService(
        prismaMock,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        new BarAccessService(prismaMock),
        {} as any,
      );

      prismaMock.barSubscription.findUnique.mockResolvedValue({
        status: SubscriptionStatus.PAST_DUE,
        plan: SubscriptionPlan.LEGEND,
        trialEndsAt: null,
        currentPeriodEnd: PAST,
        canceledAt: null,
        graceEndsAt: GRACE_EXPIRED,
        qrEnabled: true,
        promoEnabled: true,
      });
      await expect(qr.analytics('bar-1')).rejects.toBeInstanceOf(BarAccessDeniedException);

      for (const [plan, expectedTier] of [
        [SubscriptionPlan.EXPLORER, 'basic'],
        [SubscriptionPlan.INTERMEDIATE, 'trends'],
        [SubscriptionPlan.LEGEND, 'advanced'],
      ] as const) {
        prismaMock.barSubscription.findUnique.mockResolvedValue({
          status: SubscriptionStatus.PAST_DUE,
          plan,
          trialEndsAt: null,
          currentPeriodEnd: PAST,
          canceledAt: null,
          graceEndsAt: GRACE_ACTIVE,
          qrEnabled: true,
          promoEnabled: plan !== SubscriptionPlan.EXPLORER,
        });
        const res = await qr.analytics('bar-1');
        expect(res.planTier).toBe(expectedTier);
      }
    });

    it('GlobalEventsService.listForBarOwner bloquea LEGEND con suscripción vencida', async () => {
      const service = new GlobalEventsService(
        {
          bar: {
            findFirst: jest.fn().mockResolvedValue({
              id: 'bar-leg',
              subscription: {
                status: SubscriptionStatus.TRIAL,
                plan: SubscriptionPlan.LEGEND,
                trialEndsAt: PAST,
                currentPeriodEnd: PAST,
                canceledAt: null,
                graceEndsAt: null,
                qrEnabled: true,
                promoEnabled: true,
              },
            }),
          },
          globalEvent: { findMany: jest.fn().mockResolvedValue([]) },
        } as any,
        {} as any,
        {} as any,
      );
      const err = await service.listForBarOwner('owner-1').catch((e) => e);
      expect(err).toBeInstanceOf(BarAccessDeniedException);
      expect(err.getStatus()).toBe(HttpStatus.FORBIDDEN);
    });
  });

  describe('DEF-04: /bars/me/access expone estado comercial aditivo retrocompatible', () => {
    function buildStateService(sub: Record<string, unknown>, barOverrides: Record<string, unknown> = {}) {
      const bar = {
        id: 'bar-1',
        businessName: 'Bar 1',
        ownerUserId: 'owner-1',
        isActive: true,
        deletedAt: null,
        ...barOverrides,
      };
      const prismaMock: any = {
        bar: { findFirst: jest.fn().mockResolvedValue(bar) },
        barSubscription: { findUnique: jest.fn().mockResolvedValue(sub) },
      };
      return new BarAccessStateService(
        prismaMock,
        new BarAccessService(prismaMock),
        {} as any,
      );
    }

    it('preserva campos legacy y expone commercialState + metadatos en todos los escenarios', async () => {
      // 1) TRIAL vigente (EXPLORER)
      const trialSvc = buildStateService({
        status: SubscriptionStatus.TRIAL,
        plan: SubscriptionPlan.EXPLORER,
        qrEnabled: true,
        promoEnabled: false,
        trialEndsAt: FUTURE,
        currentPeriodEnd: FUTURE,
        canceledAt: null,
        graceStartedAt: null,
        graceEndsAt: null,
        cancelAtPeriodEnd: false,
        pendingPlan: null,
        pendingPlanKind: null,
        pendingPlanEffectiveAt: null,
        trialConsumedAt: NOW,
      });
      const trialRes: any = await trialSvc.getStateForOwner('owner-1');
      expect(trialRes).toMatchObject({
        barId: 'bar-1',
        status: SubscriptionStatus.TRIAL,
        plan: SubscriptionPlan.EXPLORER,
        qrEnabled: true,
        promoEnabled: false,
        commercialState: 'TRIAL_ACTIVE',
        cancelAtPeriodEnd: false,
        pendingPlan: null,
        pendingPlanKind: null,
        graceEndsAt: null,
        access: { subscriptionActive: true, canGenerateQr: true, canUsePromotions: false },
      });

      // 2) TRIAL vencido
      const trialExpRes: any = await buildStateService({
        status: SubscriptionStatus.TRIAL,
        plan: SubscriptionPlan.INTERMEDIATE,
        qrEnabled: true,
        promoEnabled: true,
        trialEndsAt: PAST,
        currentPeriodEnd: PAST,
        canceledAt: null,
        graceStartedAt: null,
        graceEndsAt: null,
        cancelAtPeriodEnd: false,
        pendingPlan: null,
        pendingPlanKind: null,
        pendingPlanEffectiveAt: null,
        trialConsumedAt: PAST,
      }).getStateForOwner('owner-1');
      expect(trialExpRes.commercialState).toBe('FIRST_PAYMENT_REJECTED');
      expect(trialExpRes.access.subscriptionActive).toBe(false);
      expect(trialExpRes.access.denialReason).toBe(BarAccessDenialReason.TRIAL_EXPIRED);

      // 3) Gracia vigente -> día 8 vencido vía reloj app
      const graceSub = {
        status: SubscriptionStatus.PAST_DUE,
        plan: SubscriptionPlan.INTERMEDIATE,
        qrEnabled: true,
        promoEnabled: true,
        trialEndsAt: null,
        currentPeriodEnd: PAST,
        canceledAt: null,
        graceStartedAt: new Date('2026-06-13T12:00:00.000Z'),
        graceEndsAt: GRACE_ACTIVE,
        cancelAtPeriodEnd: false,
        pendingPlan: null,
        pendingPlanKind: null,
        pendingPlanEffectiveAt: null,
        trialConsumedAt: null,
      };
      const graceDay0: any = await buildStateService(graceSub).getStateForOwner('owner-1');
      expect(graceDay0).toMatchObject({
        commercialState: 'RENEWAL_GRACE',
        graceEndsAt: GRACE_ACTIVE.toISOString(),
        access: { subscriptionActive: true, canGenerateQr: true, canUsePromotions: true },
      });

      process.env.DRINKQUEST_IT_CLOCK_ENABLED = '1';
      process.env.DRINKQUEST_IT_CLOCK_OFFSET_MS = String(8 * 24 * 60 * 60 * 1000);
      const graceDay8: any = await buildStateService(graceSub).getStateForOwner('owner-1');
      expect(graceDay8.commercialState).toBe('GRACE_EXPIRED');
      expect(graceDay8.access.subscriptionActive).toBe(false);
      expect(graceDay8.access.denialReason).toBe(BarAccessDenialReason.SUBSCRIPTION_GRACE_EXPIRED);
      delete process.env.DRINKQUEST_IT_CLOCK_ENABLED;
      delete process.env.DRINKQUEST_IT_CLOCK_OFFSET_MS;

      // 4) Upgrade pendiente/rechazado, Downgrade programado, Cancelación voluntaria
      const upgPending: any = await buildStateService({
        status: SubscriptionStatus.ACTIVE,
        plan: SubscriptionPlan.EXPLORER,
        qrEnabled: true,
        promoEnabled: false,
        trialEndsAt: null,
        currentPeriodEnd: FUTURE,
        canceledAt: null,
        graceStartedAt: null,
        graceEndsAt: null,
        cancelAtPeriodEnd: false,
        pendingPlan: SubscriptionPlan.LEGEND,
        pendingPlanKind: 'UPGRADE',
        pendingPlanEffectiveAt: null,
        trialConsumedAt: null,
      }).getStateForOwner('owner-1');
      expect(upgPending).toMatchObject({
        commercialState: 'UPGRADE_PENDING_PAYMENT',
        pendingPlan: SubscriptionPlan.LEGEND,
        pendingPlanKind: 'UPGRADE',
      });

      const downSched: any = await buildStateService({
        status: SubscriptionStatus.ACTIVE,
        plan: SubscriptionPlan.LEGEND,
        qrEnabled: true,
        promoEnabled: true,
        trialEndsAt: null,
        currentPeriodEnd: FUTURE,
        canceledAt: null,
        graceStartedAt: null,
        graceEndsAt: null,
        cancelAtPeriodEnd: false,
        pendingPlan: SubscriptionPlan.INTERMEDIATE,
        pendingPlanKind: 'DOWNGRADE',
        pendingPlanEffectiveAt: FUTURE,
        trialConsumedAt: null,
      }).getStateForOwner('owner-1');
      expect(downSched).toMatchObject({
        commercialState: 'DOWNGRADE_SCHEDULED',
        pendingPlan: SubscriptionPlan.INTERMEDIATE,
        pendingPlanKind: 'DOWNGRADE',
        pendingPlanEffectiveAt: FUTURE.toISOString(),
      });

      const cancelPeriod: any = await buildStateService({
        status: SubscriptionStatus.ACTIVE,
        plan: SubscriptionPlan.INTERMEDIATE,
        qrEnabled: true,
        promoEnabled: true,
        trialEndsAt: null,
        currentPeriodEnd: FUTURE,
        canceledAt: null,
        graceStartedAt: null,
        graceEndsAt: null,
        cancelAtPeriodEnd: true,
        pendingPlan: null,
        pendingPlanKind: null,
        pendingPlanEffectiveAt: null,
        trialConsumedAt: null,
      }).getStateForOwner('owner-1');
      expect(cancelPeriod).toMatchObject({
        commercialState: 'CANCEL_AT_PERIOD_END',
        cancelAtPeriodEnd: true,
      });
    });
  });

  describe('DEF-05: Límites temporales exactos, reloj unificado y reconciliación de Subscription Schedules', () => {
    it('límite exacto graceEndsAt === now unificado entre rules, isGraceActive y commercialState', () => {
      const exactBoundary = new Date(NOW.getTime());
      const subAtExact = {
        status: SubscriptionStatus.PAST_DUE,
        plan: SubscriptionPlan.LEGEND,
        trialEndsAt: null,
        currentPeriodEnd: PAST,
        canceledAt: null,
        graceEndsAt: exactBoundary,
        qrEnabled: true,
        promoEnabled: true,
      };
      expect(evaluateSubscriptionActive(subAtExact, NOW).allowed).toBe(true);
      expect(isGraceActive(exactBoundary, NOW)).toBe(true);
      expect(commercialBenefitsDuringGrace(exactBoundary, NOW).withinGrace).toBe(true);
      expect(
        resolveDrinkQuestCommercialState({
          status: SubscriptionStatus.PAST_DUE,
          plan: SubscriptionPlan.LEGEND,
          graceEndsAt: exactBoundary,
          now: NOW,
        }),
      ).toBe('RENEWAL_GRACE');

      // 1ms después: vencido en todos
      const oneMsAfter = new Date(NOW.getTime() + 1);
      expect(evaluateSubscriptionActive(subAtExact, oneMsAfter).reason).toBe(
        BarAccessDenialReason.SUBSCRIPTION_GRACE_EXPIRED,
      );
      expect(isGraceActive(exactBoundary, oneMsAfter)).toBe(false);
      expect(
        resolveDrinkQuestCommercialState({
          status: SubscriptionStatus.PAST_DUE,
          plan: SubscriptionPlan.LEGEND,
          graceEndsAt: exactBoundary,
          now: oneMsAfter,
        }),
      ).toBe('GRACE_EXPIRED');
    });

    it('reconciliación de Subscription Schedule: preserva activo, limpia al completar downgrade o cancelar', async () => {
      const makeSync = (localOverrides: Record<string, unknown>) => {
        const row = {
          ...localRow({
            barId: BAR_A,
            stripeCustomerId: 'cus_A',
            stripeSubscriptionId: 'sub_A',
            status: 'ACTIVE',
            plan: 'LEGEND',
          }),
          graceStartedAt: null,
          graceEndsAt: null,
          lastRenewalFailureAt: null,
          pendingPlan: SubscriptionPlan.EXPLORER,
          pendingPlanKind: 'DOWNGRADE',
          pendingPlanEffectiveAt: FUTURE,
          stripeScheduleId: 'sub_sched_1',
          ...localOverrides,
        };
        const prisma = makePrismaMock([row as any]);
        const mutate = jest.fn().mockImplementation(async (_id, data) => ({ id: 'sub-row', ...data }));
        const service = new StripeSubscriptionSyncService(
          prisma as any,
          { mutate, notifyAfterPersisted: jest.fn().mockResolvedValue(undefined) } as any,
          makeConfigMock() as any,
          { client: { status: 'ready', get: jest.fn().mockResolvedValue(null), set: jest.fn() } } as any,
          { markConsumed: jest.fn().mockResolvedValue(undefined) } as any,
        );
        return { service, mutate };
      };

      // 1) Schedule todavía activo -> NO borrar stripeScheduleId ni pendingPlan
      const activeSched = makeSync({});
      await activeSched.service.applyStripeSubscription(
        {
          ...(stripeSubscription({ status: 'active', priceId: 'price_legend' }) as any),
          schedule: 'sub_sched_1',
        },
        { source: 'webhook' },
      );
      expect(activeSched.mutate.mock.calls[0][1].stripeScheduleId).toBe('sub_sched_1');
      expect(activeSched.mutate.mock.calls[0][1].pendingPlan).toBeUndefined();

      // 2) Downgrade completado (schedule=null, plan pasa a EXPLORER) -> limpia pendingPlan* y stripeScheduleId=null
      const completed = makeSync({});
      await completed.service.applyStripeSubscription(
        {
          ...(stripeSubscription({
            status: 'active',
            priceId: 'price_explorer',
            metadata: { barId: BAR_A, plan: 'EXPLORER' },
          }) as any),
          schedule: null,
        },
        { source: 'webhook' },
      );
      expect(completed.mutate.mock.calls[0][1]).toMatchObject({
        plan: SubscriptionPlan.EXPLORER,
        promoEnabled: false,
        pendingPlan: null,
        pendingPlanKind: null,
        pendingPlanEffectiveAt: null,
        stripeScheduleId: null,
      });

      // 3) Recuperación de pago (PAST_DUE -> ACTIVE) limpia gracia y restaura beneficios por plan
      const recovery = makeSync({
        status: 'PAST_DUE',
        plan: 'INTERMEDIATE',
        graceStartedAt: PAST,
        graceEndsAt: GRACE_ACTIVE,
        lastRenewalFailureAt: PAST,
        pendingPlan: null,
        pendingPlanKind: null,
        stripeScheduleId: null,
      });
      await recovery.service.applyStripeSubscription(
        {
          ...(stripeSubscription({
            status: 'active',
            priceId: 'price_mixologist',
            metadata: { barId: BAR_A, plan: 'INTERMEDIATE' },
          }) as any),
          schedule: null,
        },
        { source: 'webhook' },
      );
      expect(recovery.mutate.mock.calls[0][1]).toMatchObject({
        status: SubscriptionStatus.ACTIVE,
        plan: SubscriptionPlan.INTERMEDIATE,
        qrEnabled: true,
        promoEnabled: true,
        graceStartedAt: null,
        graceEndsAt: null,
        lastRenewalFailureAt: null,
      });
    });
  });

  describe('DEF-06: Eliminación BAR vinculada a Stripe sin bandera obsoleta y garantizando no dejar renovaciones activas', () => {
    function buildDeletionService(opts: {
      cancelEnabled: boolean;
      secretPresent: boolean;
      workerDisabled: boolean;
    }) {
      if (opts.workerDisabled) {
        process.env.DRINKQUEST_IT_DISABLE_SUBSCRIPTION_CANCELLATION_WORKER = '1';
      } else {
        delete process.env.DRINKQUEST_IT_DISABLE_SUBSCRIPTION_CANCELLATION_WORKER;
      }

      const configMock: any = {
        get: jest.fn((key: string) => {
          if (key === 'STRIPE_CANCEL_ENABLED') return opts.cancelEnabled ? 'true' : 'false';
          if (key === 'payments.stripeCancelEnabled') return opts.cancelEnabled;
          if (key === 'STRIPE_SECRET_KEY') return opts.secretPresent ? 'sk_test_123' : '';
          return undefined;
        }),
      };

      const tx: any = {
        $executeRaw: jest.fn().mockResolvedValue(undefined),
        user: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'owner-1',
            passwordHash: 'hash',
            role: Role.BAR,
            avatarUrl: null,
          }),
          delete: jest.fn().mockResolvedValue({}),
        },
        bar: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'bar-1',
            deletedAt: null,
            isActive: true,
            phone: null,
            businessName: 'Bar',
          }),
          update: jest.fn(),
        },
        qrSession: { updateMany: jest.fn() },
        barPromotion: { updateMany: jest.fn() },
        barSpecialDrink: { updateMany: jest.fn() },
        barVenueEvent: { updateMany: jest.fn() },
        barRooftopPackage: { updateMany: jest.fn() },
        barMissionSeason: { updateMany: jest.fn() },
        barMenuItem: { updateMany: jest.fn() },
        barReservation: { findMany: jest.fn().mockResolvedValue([]), update: jest.fn() },
        barSubscription: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'sub-1',
            status: SubscriptionStatus.ACTIVE,
            canceledAt: null,
            stripeSubscriptionId: 'sub_stripe_live',
            stripeCustomerId: 'cus_stripe_live',
          }),
          update: jest.fn(),
        },
        barSubscriptionEvent: { create: jest.fn() },
        subscriptionCancellationJob: {
          create: jest.fn().mockResolvedValue({}),
          upsert: jest.fn().mockResolvedValue({}),
        },
        refreshToken: { updateMany: jest.fn(), deleteMany: jest.fn() },
        deviceToken: { deleteMany: jest.fn() },
        passwordReset: { deleteMany: jest.fn() },
        emailVerification: { deleteMany: jest.fn() },
        report: { updateMany: jest.fn() },
        accountDeletionAudit: { create: jest.fn() },
      };

      const prismaMock: any = {
        $transaction: jest.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
      };
      const port = new SubscriptionProviderCancellationPort(configMock);
      const requestCancel = jest.spyOn(port, 'requestCancel').mockResolvedValue('canceled');
      // E.9.18.7: la verificación RO nunca toca la red en tests; por defecto Stripe NO confirma cancelación previa.
      const verify = jest
        .spyOn(port, 'verifySubscriptionAlreadyCanceled')
        .mockResolvedValue({ outcome: 'not_canceled', reason: 'status_not_canceled' });
      const cancelSvc = new SubscriptionCancellationService(prismaMock, port);
      cancelSvc.onModuleInit();

      const deletion = new BarAccountDeletionService(
        prismaMock,
        { enqueueKeys: jest.fn().mockResolvedValue(0) } as any,
        {
          markRevoked: jest.fn().mockResolvedValue(true),
          forceDisconnect: jest.fn(),
          clearRevoked: jest.fn(),
        } as any,
        cancelSvc,
        { create: jest.fn() } as any,
        { isMailEnabled: jest.fn(() => false), isConfigured: jest.fn(() => false) } as any,
        configMock,
        {
          anonymizeChatForUserPublic: jest.fn(),
          wipeUserOwnedData: jest.fn(),
          collectOwnedStorageKeys: jest.fn().mockResolvedValue(new Set()),
        } as any,
      );
      return { deletion, cancelSvc, tx, requestCancel, verify };
    }

    it('permite hard-delete solo si Stripe confirma la cancelación, no solo porque el worker esté activo', async () => {
      const { deletion, cancelSvc, tx, requestCancel } = buildDeletionService({
        cancelEnabled: true,
        secretPresent: true,
        workerDisabled: false,
      });
      try {
        const res = await deletion.deleteOwnBarAccount('owner-1', 'Secret123!');
        expect(requestCancel).toHaveBeenCalledWith({
          barId: 'bar-1',
          stripeSubscriptionId: 'sub_stripe_live',
          stripeCustomerId: 'cus_stripe_live',
        });
        expect(res.deleted).toBe(true);
        // E.9.18.7: cancelación confirmada por el proveedor → no queda trabajo externo pendiente.
        expect(tx.subscriptionCancellationJob.create).not.toHaveBeenCalled();
        expect(tx.subscriptionCancellationJob.upsert).toHaveBeenCalledWith(
          expect.objectContaining({
            create: expect.objectContaining({ status: 'COMPLETED' }),
          }),
        );
      } finally {
        cancelSvc.onModuleDestroy();
      }
    });

    it('bloquea hard-delete si el worker está activo pero Stripe no confirma la cancelación', async () => {
      const { deletion, cancelSvc, tx, requestCancel } = buildDeletionService({
        cancelEnabled: true,
        secretPresent: true,
        workerDisabled: false,
      });
      requestCancel.mockResolvedValue('blocked_awaiting_policy');
      try {
        await expect(deletion.deleteOwnBarAccount('owner-1', 'Secret123!')).rejects.toBeInstanceOf(
          ConflictException,
        );
        expect(requestCancel).toHaveBeenCalled();
        expect(tx.user.delete).not.toHaveBeenCalled();
        expect(tx.subscriptionCancellationJob.create).not.toHaveBeenCalled();
      } finally {
        cancelSvc.onModuleDestroy();
      }
    });

    it('bloquea hard-delete si el worker está activo y la cancelación en Stripe falla', async () => {
      const { deletion, cancelSvc, tx, requestCancel } = buildDeletionService({
        cancelEnabled: true,
        secretPresent: true,
        workerDisabled: false,
      });
      requestCancel.mockRejectedValue(new Error('stripe_cancel_failed'));
      try {
        await expect(deletion.deleteOwnBarAccount('owner-1', 'Secret123!')).rejects.toBeInstanceOf(
          ConflictException,
        );
        expect(tx.user.delete).not.toHaveBeenCalled();
      } finally {
        cancelSvc.onModuleDestroy();
      }
    });

    it('bloquea con 409 si el worker de cancelación está deshabilitado (no deja renovaciones activas)', async () => {
      const { deletion, cancelSvc, tx, requestCancel } = buildDeletionService({
        cancelEnabled: true,
        secretPresent: true,
        workerDisabled: true,
      });
      try {
        await expect(deletion.deleteOwnBarAccount('owner-1', 'Secret123!')).rejects.toBeInstanceOf(
          ConflictException,
        );
        expect(requestCancel).not.toHaveBeenCalled();
        expect(tx.user.delete).not.toHaveBeenCalled();
      } finally {
        cancelSvc.onModuleDestroy();
      }
    });

    it('bloquea con 409 si falta STRIPE_SECRET_KEY aunque STRIPE_CANCEL_ENABLED=true', async () => {
      const { deletion, cancelSvc, tx, requestCancel } = buildDeletionService({
        cancelEnabled: true,
        secretPresent: false,
        workerDisabled: false,
      });
      try {
        await expect(deletion.deleteOwnBarAccount('owner-1', 'Secret123!')).rejects.toBeInstanceOf(
          ConflictException,
        );
        expect(requestCancel).not.toHaveBeenCalled();
        expect(tx.user.delete).not.toHaveBeenCalled();
      } finally {
        cancelSvc.onModuleDestroy();
      }
    });

    describe('E.9.18.7: verificación RO de suscripción ya cancelada (sin worker ni STRIPE_CANCEL_ENABLED)', () => {
      const confirmed = { outcome: 'confirmed_canceled' } as const;

      it('permite hard-delete con worker deshabilitado y cancelación off cuando Stripe confirma cancelada; job COMPLETED; sin requestCancel', async () => {
        const { deletion, cancelSvc, tx, requestCancel, verify } = buildDeletionService({
          cancelEnabled: false,
          secretPresent: true,
          workerDisabled: true,
        });
        verify.mockResolvedValue(confirmed);
        try {
          const res = await deletion.deleteOwnBarAccount('owner-1', 'Secret123!');
          expect(res.deleted).toBe(true);
          expect(res.purgeStatus).toBe('completed');
          expect(requestCancel).not.toHaveBeenCalled();
          expect(verify).toHaveBeenCalledWith({
            barId: 'bar-1',
            stripeSubscriptionId: 'sub_stripe_live',
            stripeCustomerId: 'cus_stripe_live',
          });
          expect(tx.subscriptionCancellationJob.create).not.toHaveBeenCalled();
          expect(tx.subscriptionCancellationJob.upsert).toHaveBeenCalledWith(
            expect.objectContaining({
              create: expect.objectContaining({
                status: 'COMPLETED',
                stripeSubscriptionId: 'sub_stripe_live',
              }),
            }),
          );
        } finally {
          cancelSvc.onModuleDestroy();
        }
      });

      it.each([
        ['suscripción activa', { outcome: 'not_canceled', reason: 'status_not_canceled' }],
        ['schedule pendiente', { outcome: 'not_canceled', reason: 'schedule_present' }],
        ['discrepancia de customer', { outcome: 'identity_mismatch', reason: 'customer_id' }],
        ['HTTP 404 (no concluyente)', { outcome: 'unverifiable', reason: 'not_found' }],
        ['error del proveedor', { outcome: 'unverifiable', reason: 'provider_error' }],
      ])('bloquea con 409 (worker off, cancelación off) ante %s', async (_name, v) => {
        const { deletion, cancelSvc, tx, requestCancel, verify } = buildDeletionService({
          cancelEnabled: false,
          secretPresent: true,
          workerDisabled: true,
        });
        verify.mockResolvedValue(v as any);
        try {
          await expect(deletion.deleteOwnBarAccount('owner-1', 'Secret123!')).rejects.toBeInstanceOf(
            ConflictException,
          );
          expect(requestCancel).not.toHaveBeenCalled();
          expect(tx.user.delete).not.toHaveBeenCalled();
          expect(tx.subscriptionCancellationJob.upsert).not.toHaveBeenCalled();
        } finally {
          cancelSvc.onModuleDestroy();
        }
      });

      it('bloquea con 409 si la verificación lanza excepción (fail-closed)', async () => {
        const { deletion, cancelSvc, tx, verify } = buildDeletionService({
          cancelEnabled: false,
          secretPresent: true,
          workerDisabled: true,
        });
        verify.mockRejectedValue(new Error('network down'));
        try {
          await expect(deletion.deleteOwnBarAccount('owner-1', 'Secret123!')).rejects.toBeInstanceOf(
            ConflictException,
          );
          expect(tx.user.delete).not.toHaveBeenCalled();
        } finally {
          cancelSvc.onModuleDestroy();
        }
      });
    });
  });

  describe('DEF-07: Habilitación administrativa de promociones respeta restricción del plan Explorer', () => {
    it('AdminSubscriptionsService.enablePromotions rechaza EXPLORER y permite INTERMEDIATE/LEGEND', async () => {
      const bar = {
        id: 'bar-1',
        businessName: 'Bar',
        ownerUserId: 'owner-1',
        isActive: true,
        deletedAt: null,
      };
      const mutate = jest.fn().mockImplementation(async (_id, data) => ({
        id: 'sub-1',
        status: SubscriptionStatus.ACTIVE,
        plan: SubscriptionPlan.INTERMEDIATE,
        qrEnabled: true,
        promoEnabled: true,
        trialEndsAt: null,
        currentPeriodEnd: FUTURE,
        canceledAt: null,
        graceEndsAt: null,
        lastStatusChangedAt: NOW,
        statusReason: null,
        updatedByAdminId: 'admin-1',
        ...data,
      }));
      const requireSubscription = jest.fn();
      const prismaMock: any = {
        bar: { findFirst: jest.fn().mockResolvedValue(bar) },
        barSubscription: { findUnique: requireSubscription },
      };
      const adminSvc = new AdminSubscriptionsService(
        prismaMock,
        { requireSubscription, mutate, addDays: jest.fn() } as any,
        new BarAccessService(prismaMock),
      );

      requireSubscription.mockResolvedValue({
        id: 'sub-1',
        status: SubscriptionStatus.ACTIVE,
        plan: SubscriptionPlan.EXPLORER,
        promoEnabled: false,
        qrEnabled: true,
      });
      await expect(adminSvc.enablePromotions('bar-1', 'admin-1', 'test')).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(mutate).not.toHaveBeenCalled();

      requireSubscription.mockResolvedValue({
        id: 'sub-1',
        status: SubscriptionStatus.ACTIVE,
        plan: SubscriptionPlan.INTERMEDIATE,
        promoEnabled: false,
        qrEnabled: true,
      });
      await expect(adminSvc.enablePromotions('bar-1', 'admin-1', 'test')).resolves.toBeDefined();
      expect(mutate).toHaveBeenCalledTimes(1);
    });

    it('BarSubscriptionService.activateSubscription nunca habilita promoEnabled para EXPLORER', async () => {
      const update = jest.fn().mockImplementation(async ({ data }) => ({ id: 'sub-1', ...data }));
      const prismaMock: any = {
        barSubscription: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'sub-1',
            status: SubscriptionStatus.TRIAL,
            plan: SubscriptionPlan.EXPLORER,
          }),
          update,
        },
        barSubscriptionEvent: { create: jest.fn() },
      };
      const svc = new BarSubscriptionService(
        prismaMock,
        { get: jest.fn(() => 30) } as any,
        { afterSubscriptionPersisted: jest.fn() } as any,
      );
      await svc.activateSubscription('bar-1', { plan: SubscriptionPlan.EXPLORER });
      expect(update.mock.calls[0][0].data.promoEnabled).toBe(false);
    });
  });

  describe('Matriz comercial de los 3 planes, ciclo completo y preservación Dahlia', () => {
    it.each([
      [SubscriptionPlan.EXPLORER, false],
      [SubscriptionPlan.INTERMEDIATE, true],
      [SubscriptionPlan.LEGEND, true],
    ])('plan %s respeta límites temporales exactos (trial, active, gracia y primer cobro fallido)', (plan, expectsPromo) => {
      const exactNow = new Date(NOW.getTime());
      const minus1Ms = new Date(NOW.getTime() - 1);

      // Trial exacto vs vencido por 1ms
      expect(
        evaluateQrAccess(
          {
            status: SubscriptionStatus.TRIAL,
            trialEndsAt: exactNow,
            currentPeriodEnd: null,
            canceledAt: null,
            graceEndsAt: null,
            qrEnabled: true,
            promoEnabled: expectsPromo,
          },
          NOW,
        ).allowed,
      ).toBe(true);
      expect(
        evaluateSubscriptionActive(
          {
            status: SubscriptionStatus.TRIAL,
            trialEndsAt: minus1Ms,
            currentPeriodEnd: null,
            canceledAt: null,
            graceEndsAt: null,
            qrEnabled: true,
            promoEnabled: expectsPromo,
          },
          NOW,
        ),
      ).toMatchObject({ allowed: false, reason: BarAccessDenialReason.TRIAL_EXPIRED });

      // Active exacto vs vencido por 1ms
      expect(
        evaluatePromotionsAccess(
          {
            status: SubscriptionStatus.ACTIVE,
            trialEndsAt: null,
            currentPeriodEnd: exactNow,
            canceledAt: null,
            graceEndsAt: null,
            qrEnabled: true,
            promoEnabled: expectsPromo,
          },
          NOW,
        ).allowed,
      ).toBe(expectsPromo);
      expect(
        evaluateSubscriptionActive(
          {
            status: SubscriptionStatus.ACTIVE,
            trialEndsAt: null,
            currentPeriodEnd: minus1Ms,
            canceledAt: null,
            graceEndsAt: null,
            qrEnabled: true,
            promoEnabled: expectsPromo,
          },
          NOW,
        ),
      ).toMatchObject({ allowed: false, reason: BarAccessDenialReason.SUBSCRIPTION_EXPIRED });

      // Primer cobro rechazado (PAST_DUE sin gracia)
      expect(
        evaluateSubscriptionActive(
          {
            status: SubscriptionStatus.PAST_DUE,
            trialEndsAt: PAST,
            currentPeriodEnd: null,
            canceledAt: null,
            graceEndsAt: null,
            qrEnabled: false,
            promoEnabled: false,
          },
          NOW,
        ),
      ).toMatchObject({ allowed: false, reason: BarAccessDenialReason.SUBSCRIPTION_PAST_DUE });

      // Gracia vigente y vencida
      expect(
        evaluatePromotionsAccess(
          {
            status: SubscriptionStatus.PAST_DUE,
            trialEndsAt: null,
            currentPeriodEnd: PAST,
            canceledAt: null,
            graceEndsAt: exactNow,
            qrEnabled: true,
            promoEnabled: expectsPromo,
          },
          NOW,
        ).allowed,
      ).toBe(expectsPromo);
      expect(
        evaluateSubscriptionActive(
          {
            status: SubscriptionStatus.PAST_DUE,
            trialEndsAt: null,
            currentPeriodEnd: PAST,
            canceledAt: null,
            graceEndsAt: minus1Ms,
            qrEnabled: true,
            promoEnabled: expectsPromo,
          },
          NOW,
        ),
      ).toMatchObject({ allowed: false, reason: BarAccessDenialReason.SUBSCRIPTION_GRACE_EXPIRED });
    });

    it('recuperación de pago, upgrade rechazado y liberación externa de schedule', async () => {
      const makeSync = (localOverrides: Record<string, unknown>) => {
        const row = {
          ...localRow({
            barId: BAR_A,
            stripeCustomerId: 'cus_A',
            stripeSubscriptionId: 'sub_A',
            status: 'ACTIVE',
            plan: 'LEGEND',
          }),
          graceStartedAt: null,
          graceEndsAt: null,
          lastRenewalFailureAt: null,
          pendingPlan: null,
          pendingPlanKind: null,
          pendingPlanEffectiveAt: null,
          stripeScheduleId: null,
          ...localOverrides,
        };
        const prisma = makePrismaMock([row as any]);
        const mutate = jest.fn().mockImplementation(async (_id, data) => ({ id: 'sub-row', ...data }));
        const sync = new StripeSubscriptionSyncService(
          prisma as any,
          { mutate, notifyAfterPersisted: jest.fn().mockResolvedValue(undefined) } as any,
          makeConfigMock() as any,
          {
            get: jest.fn(() => null),
            set: jest.fn(),
          } as any,
          { recordTrialConsumed: jest.fn() } as any,
        );
        return { sync, mutate };
      };

      // Recuperación de pago (PAST_DUE en gracia -> ACTIVE): limpia gracia
      const rec = makeSync({
        status: SubscriptionStatus.PAST_DUE,
        plan: SubscriptionPlan.INTERMEDIATE,
        graceStartedAt: PAST,
        graceEndsAt: GRACE_ACTIVE,
        lastRenewalFailureAt: PAST,
      });
      await rec.sync.applyStripeSubscription(
        stripeSubscription({
          id: 'sub_A',
          customer: 'cus_A',
          metadata: { barId: BAR_A },
          status: 'active',
          priceId: 'price_mixologist',
        }),
        { source: 'webhook' },
      );
      expect(rec.mutate.mock.calls[0][1]).toMatchObject({
        status: SubscriptionStatus.ACTIVE,
        plan: SubscriptionPlan.INTERMEDIATE,
        graceStartedAt: null,
        graceEndsAt: null,
        lastRenewalFailureAt: null,
        qrEnabled: true,
        promoEnabled: true,
      });

      // Upgrade rechazado (pending_update presente): conserva plan anterior y marca UPGRADE pendiente
      const upg = makeSync({
        status: SubscriptionStatus.ACTIVE,
        plan: SubscriptionPlan.EXPLORER,
      });
      await upg.sync.applyStripeSubscription(
        {
          ...stripeSubscription({
            id: 'sub_A',
            customer: 'cus_A',
            metadata: { barId: BAR_A },
            status: 'active',
            priceId: 'price_legend',
          }),
          pending_update: { expires_at: Math.floor(FUTURE.getTime() / 1000) },
        } as any,
        { source: 'webhook' },
      );
      expect(upg.mutate.mock.calls[0][1]).toMatchObject({
        plan: SubscriptionPlan.EXPLORER,
        pendingPlan: SubscriptionPlan.LEGEND,
        pendingPlanKind: 'UPGRADE',
        promoEnabled: false,
      });

      // Liberación externa de schedule de downgrade (schedule: null sin cambio de plan): limpia schedule y pending
      const rel = makeSync({
        status: SubscriptionStatus.ACTIVE,
        plan: SubscriptionPlan.LEGEND,
        stripeScheduleId: 'sub_sched_ext',
        pendingPlan: SubscriptionPlan.EXPLORER,
        pendingPlanKind: 'DOWNGRADE',
      });
      await rel.sync.applyStripeSubscription(
        {
          ...stripeSubscription({
            id: 'sub_A',
            customer: 'cus_A',
            metadata: { barId: BAR_A },
            status: 'active',
            priceId: 'price_legend',
          }),
          schedule: null,
        } as any,
        { source: 'webhook' },
      );
      expect(rel.mutate.mock.calls[0][1]).toMatchObject({
        stripeScheduleId: null,
        pendingPlan: null,
        pendingPlanKind: null,
      });
    });

    it('preserva intacto el fix Dahlia en resolveInvoiceSubscriptionId', () => {
      expect(
        resolveInvoiceSubscriptionId({
          parent: { subscription_details: { subscription: 'sub_dahlia_1' } },
        }),
      ).toBe('sub_dahlia_1');
      expect(resolveInvoiceSubscriptionId({ subscription: 'sub_legacy_1' })).toBe('sub_legacy_1');
    });
  });
});
