import { Injectable, NotFoundException } from '@nestjs/common';
import { resolveAppNow } from '../../common/time/app-clock.util';
import { PrismaService } from '../../database/prisma.service';
import { isBarCommerciallyClosed } from '../payments/bar-commercial-state.util';
import { resolveDrinkQuestCommercialState } from '../payments/stripe-commercial-state.util';
import { BarAccessService } from './bar-access.service';
import { BarSubscriptionService } from './bar-subscription.service';
import { BarAccessStateResponseDto } from './dto/bar-access-state-response.dto';
import { toIso } from './mappers/bar-subscription-response.mapper';

@Injectable()
export class BarAccessStateService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly barAccess: BarAccessService,
    private readonly subscriptions: BarSubscriptionService,
  ) {}

  async getStateForOwner(ownerUserId: string): Promise<BarAccessStateResponseDto> {
    const bar = await this.prisma.bar.findFirst({
      where: { ownerUserId, deletedAt: null },
      select: {
        id: true,
        businessName: true,
        ownerUserId: true,
        isActive: true,
        deletedAt: true,
      },
    });
    if (!bar) {
      throw new NotFoundException('Local no encontrado.');
    }

    let subscription = await this.prisma.barSubscription.findUnique({
      where: { barId: bar.id },
    });
    // Bares antiguos / migraciones incompletas: crea trial en lugar de romper el panel.
    if (!subscription) {
      try {
        subscription = await this.subscriptions.createTrialSubscription(bar.id);
      } catch {
        subscription = await this.prisma.barSubscription.findUnique({
          where: { barId: bar.id },
        });
      }
    }
    if (!subscription) {
      throw new NotFoundException('No existe suscripción para este local.');
    }

    const now = resolveAppNow();
    const ctx = { bar, subscription };
    const subDecision = this.barAccess.canGenerateQr(ctx, now);
    const promoDecision = this.barAccess.canUsePromotions(ctx, now);
    const commercialState = resolveDrinkQuestCommercialState({
      status: subscription.status,
      plan: subscription.plan,
      trialEndsAt: subscription.trialEndsAt,
      graceEndsAt: subscription.graceEndsAt,
      pendingPlanKind: subscription.pendingPlanKind,
      cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
      barCommerciallyClosed: isBarCommerciallyClosed(bar),
      now,
    });

    return {
      barId: bar.id,
      status: subscription.status,
      plan: subscription.plan,
      qrEnabled: subscription.qrEnabled,
      promoEnabled: subscription.promoEnabled,
      trialEndsAt: toIso(subscription.trialEndsAt),
      currentPeriodEnd: toIso(subscription.currentPeriodEnd),
      access: {
        subscriptionActive: this.barAccess.isSubscriptionActive(ctx, now),
        canGenerateQr: subDecision.allowed,
        canUsePromotions: promoDecision.allowed,
        denialReason: subDecision.reason ?? promoDecision.reason,
        denialMessage: subDecision.message ?? promoDecision.message,
      },
      commercialState,
      graceStartedAt: toIso(subscription.graceStartedAt),
      graceEndsAt: toIso(subscription.graceEndsAt),
      cancelAtPeriodEnd: Boolean(subscription.cancelAtPeriodEnd),
      pendingPlan: subscription.pendingPlan ?? null,
      pendingPlanKind: subscription.pendingPlanKind ?? null,
      pendingPlanEffectiveAt: toIso(subscription.pendingPlanEffectiveAt),
      trialConsumedAt: toIso(subscription.trialConsumedAt),
    };
  }
}
