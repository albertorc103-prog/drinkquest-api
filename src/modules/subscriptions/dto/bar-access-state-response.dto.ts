import { SubscriptionPlan, SubscriptionStatus } from '@prisma/client';
import { DrinkQuestCommercialState } from '../../payments/stripe-commercial-state.util';
import { BarAccessDenialReason } from '../enums/bar-access-denial-reason.enum';

export interface BarAccessFlagsDto {
  subscriptionActive: boolean;
  canGenerateQr: boolean;
  canUsePromotions: boolean;
  denialReason?: BarAccessDenialReason;
  denialMessage?: string;
}

/** Estado SaaS autoritativo para dashboard BAR (Android y web). */
export interface BarAccessStateResponseDto {
  barId: string;
  status: SubscriptionStatus;
  plan: SubscriptionPlan;
  qrEnabled: boolean;
  promoEnabled: boolean;
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
  access: BarAccessFlagsDto;
  /** Campos comerciales aditivos (E.9.14 / DEF-04), retrocompatibles con Android y web. */
  commercialState: DrinkQuestCommercialState;
  graceStartedAt: string | null;
  graceEndsAt: string | null;
  cancelAtPeriodEnd: boolean;
  pendingPlan: SubscriptionPlan | null;
  pendingPlanKind: string | null;
  pendingPlanEffectiveAt: string | null;
  trialConsumedAt: string | null;
}
